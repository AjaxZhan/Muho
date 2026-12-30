import { randomUUID } from 'node:crypto';
import type { HcClient } from '@muho/hc-client';
import { and, eq } from 'drizzle-orm';
import { nodes } from '../db/schema.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import { getHarnessAdapter, type NodeLaunchContext } from './index.ts';
import { agySessionRole, isKnownChildSession } from './session-lineage.ts';
import type { SessionMirrorService } from './session-mirror.ts';

type NodeRow = typeof nodes.$inferSelect;
type State = NodeRow['sessionBindingState'];
type Hook = Record<string, unknown>;
type Selection = {
  id: string | null;
  path: string | null;
  state: State;
  reason: string;
  sequence?: number;
};

export class SessionConflict extends Error {}
export class InvalidTranscript extends Error {}

export function isSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== 'pending' &&
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}$/.test(value)
  );
}

export function sessionDeliveryBlocked(state: State): boolean {
  return state === 'conflict' || state === 'invalid_child' || state === 'child_view';
}

function transcriptPath(body: Hook, client: string): string | null {
  const raw = body.transcript_path ?? body.transcriptPath;
  if (typeof raw === 'string' && raw) {
    const normalized = raw.replaceAll('\\', '/');
    if (
      client === 'mcode' &&
      normalized.includes('minimax-plugin-hooks/transcripts/') &&
      normalized.endsWith('.compatible.jsonl')
    )
      return null;
    return raw;
  }
  if (client === 'kimi' && typeof body.session_dir === 'string' && body.session_dir.trim()) {
    return body.session_dir.replace(/[\\/]$/, '') + '/agents/main/wire.jsonl';
  }
  return null;
}

function isInternal(body: Hook, id: string, path: string | null, client: string): boolean {
  const event = body.hook_event_name ?? body.hookEventName;
  const root = body.rootConversationId ?? body.root_conversation_id ?? body.root_session_id;
  const agent = body.agent_id ?? body.agentId;
  const normalized = path?.replaceAll('\\', '/');
  return Boolean(
    (event && event !== 'SessionStart') ||
      (root && root !== id) ||
      (body.session_id && body.conversationId && body.session_id !== body.conversationId) ||
      body.isSubagent ||
      body.is_subagent ||
      body.subagent_id ||
      body.subagentId ||
      body.team_name ||
      body.teamName ||
      body.teammate_id ||
      body.parentConversationId ||
      body.parent_conversation_id ||
      ((body.parent_session_id || body.parentSessionId) && body.source !== 'fork') ||
      (agent && agent !== 'main') ||
      (client === 'claude' && normalized?.includes('/subagents/')) ||
      (client === 'kimi' &&
        normalized?.includes('/agents/') &&
        !normalized.endsWith('/agents/main/wire.jsonl')),
  );
}

function key(row: NodeRow) {
  return and(eq(nodes.missionId, row.missionId), eq(nodes.id, row.id));
}

/** A Node owns one foreground selection. Only its active launch can change it. */
export class SessionBindingService {
  constructor(
    private readonly store: MissionStore,
    private readonly mirror: SessionMirrorService,
    private readonly hc: HcClient,
    private readonly validPath: (path: string) => boolean,
    private readonly notify: (row: NodeRow) => void,
  ) {}

  private readonly operations = new Set<string>();
  private readonly legacyChecks = new Set<string>();
  private readonly sealed = new Set<string>();
  private readonly observations = new Map<string, Promise<boolean>>();
  private readonly legacyCandidates = new Map<
    string,
    { launch: string | null; id: string; path: string | null }
  >();

  isChanging(missionId: string, nodeId: string): boolean {
    const key = missionId + ':' + nodeId;
    return this.operations.has(key) || this.legacyChecks.has(key);
  }

  /** Pin the selected transcript until the exclusive terminal cleanup finishes. */
  sealTerminal(row: NodeRow) {
    this.assertCurrent(row);
    const target = row.missionId + ':' + row.id;
    if (this.observations.has(target + ':' + row.sessionLaunchId)) {
      throw new SessionConflict('A foreground session report is still being verified. Retry.');
    }
    this.sealed.add(target);
  }

  async exclusive<T>(missionId: string, nodeId: string, action: () => Promise<T>): Promise<T> {
    const target = missionId + ':' + nodeId;
    if (this.operations.has(target))
      throw new SessionConflict('A session change is already in progress.');
    this.operations.add(target);
    try {
      const row = this.store.getNodeRow(missionId, nodeId);
      const pending = this.observations.get(target + ':' + row?.sessionLaunchId);
      if (pending) await pending;
      return await action();
    } finally {
      this.sealed.delete(target);
      this.operations.delete(target);
    }
  }

  private context(row: NodeRow, id: string): NodeLaunchContext {
    const config = this.store.readMissionYaml(row.missionId).nodes.find((n) => n.id === row.id);
    if (
      !config?.agent ||
      config.agent.client !== row.client ||
      config.hc.machine !== row.hcMachine
    ) {
      throw new SessionConflict('The node configuration changed. Refresh the node and retry.');
    }
    return {
      missionId: row.missionId,
      node: { ...config, agent: { ...config.agent, session_id: id } },
      effectiveWorkspacePath: row.effectiveWorkspacePath ?? row.workspacePath,
      nodeToken: '',
      developerInstructions: '',
    };
  }

  private occupied(row: NodeRow, id: string) {
    return (
      this.store.findSessionOwner(id, {
        machine: row.hcMachine,
        excludeMissionId: row.missionId,
        excludeNodeId: row.id,
      }) ||
      (row.hcMachine === 'local' &&
        this.store.listOperatorSessions().some((o) => o.sessionId === id))
    );
  }

  isCurrent(row: NodeRow): boolean {
    const latest = this.store.getNodeRow(row.missionId, row.id);
    return (
      !!latest &&
      latest.sessionLaunchId === row.sessionLaunchId &&
      latest.bindingVersion === row.bindingVersion &&
      latest.sessionSequence === row.sessionSequence &&
      latest.sessionId === row.sessionId &&
      latest.rolloutPath === row.rolloutPath &&
      latest.hcAddress === row.hcAddress &&
      latest.client === row.client &&
      latest.hcMachine === row.hcMachine &&
      latest.effectiveWorkspacePath === row.effectiveWorkspacePath
    );
  }

  assertCurrent(row: NodeRow) {
    if (!this.isCurrent(row))
      throw new SessionConflict(
        'Session changed during the operation. Retry with the current session.',
      );
  }

  beginLaunch(row: NodeRow, launchId: string) {
    this.assertCurrent(row);
    if (this.observations.has(row.missionId + ':' + row.id + ':' + row.sessionLaunchId)) {
      throw new SessionConflict('A foreground session report is still being verified. Retry.');
    }
    this.legacyCandidates.delete(row.missionId + ':' + row.id);
    this.store.db
      .update(nodes)
      .set({
        sessionLaunchId: launchId,
        memoryLaunchAt: Date.now(),
        sessionSequence: 0,
        bindingVersion: row.bindingVersion + 1,
      })
      .where(key(row))
      .run();
  }

  reset(row: NodeRow) {
    this.store.db
      .update(nodes)
      .set({
        sessionLaunchId: randomUUID(),
        memoryLaunchAt: null,
        sessionSequence: 0,
        bindingVersion: row.bindingVersion + 1,
      })
      .where(key(row))
      .run();
    this.clear(this.store.getNodeRow(row.missionId, row.id)!);
  }

  /** Only roll back a failed launch if no newer launch or hook has taken its place. */
  failedLaunch(row: NodeRow, launchId: string) {
    const latest = this.store.getNodeRow(row.missionId, row.id);
    if (latest?.sessionLaunchId !== launchId) return;
    this.store.db
      .update(nodes)
      .set({ sessionLaunchId: randomUUID(), memoryLaunchAt: null, sessionSequence: 0 })
      .where(key(row))
      .run();
    const revoked = this.store.getNodeRow(row.missionId, row.id)!;
    if (row.sessionId && this.occupied(row, row.sessionId)) {
      this.hold(revoked, 'conflict');
      return;
    }
    this.commit(revoked, {
      id: row.sessionId,
      path: row.rolloutPath,
      state: row.sessionBindingState,
      reason: 'launch_failed',
    });
  }

  clear(row: NodeRow) {
    this.commit(row, { id: null, path: null, state: 'pending_new', reason: 'fresh' });
  }

  private commit(row: NodeRow, selection: Selection): boolean {
    const { missionId, id: nodeId } = row;
    const { id, path, state, sequence, reason } = selection;
    if (this.sealed.has(missionId + ':' + nodeId)) return false;
    const changed =
      id !== row.sessionId || path !== row.rolloutPath || state !== row.sessionBindingState;
    const committed = this.store.db.transaction(
      () => {
        if (!this.isCurrent(row)) return false;
        if (id && state === 'confirmed' && this.occupied(row, id)) return false;
        if (!changed && sequence === undefined) return false;
        const version = row.bindingVersion + Number(changed);
        this.store.db
          .update(nodes)
          .set({
            sessionBindingState: state,
            bindingVersion: version,
            sessionSequence: sequence ?? row.sessionSequence,
          })
          .where(key(row))
          .run();
        if (!changed) return false;
        if (id !== row.sessionId || path !== row.rolloutPath) {
          if (id && path) {
            this.mirror.bindSession(
              { missionId, nodeId, machine: row.hcMachine, sessionId: id, remotePath: path },
              true,
            );
          } else {
            this.mirror.unbindSession(missionId, nodeId);
            this.store.patchNodeRuntime(missionId, nodeId, {
              sessionId: id,
              rolloutPath: null,
              deferSessionYaml: true,
            });
          }
        }
        this.store.appendEvent({
          missionId,
          targetNode: nodeId,
          actorNode: 'system:session',
          kind: 'session.binding',
          payload: {
            previousSessionId: row.sessionId,
            sessionId: id,
            state,
            reason,
            version,
            launchId: row.sessionLaunchId,
          },
        });
        return true;
      },
      { behavior: 'immediate' },
    );
    if (committed) {
      this.repairProjection(missionId, nodeId);
      this.notify(this.store.getNodeRow(missionId, nodeId)!);
    }
    return committed;
  }

  repairProjection(missionId: string, nodeId: string) {
    try {
      this.store.projectSessionId(missionId, nodeId);
    } catch {
      // SQLite keeps the pending bit. A subsequent refresh retries after the file is writable.
    }
  }

  private hold(
    row: NodeRow,
    state: 'conflict' | 'child_view' | 'invalid_child',
    sequence?: number,
  ) {
    this.commit(row, { id: row.sessionId, path: row.rolloutPath, state, reason: state, sequence });
  }

  /** Returns false for internal events, so they also skip primary-only instructions. */
  async observe(row: NodeRow, launchId: string | null, body: Hook): Promise<boolean> {
    if (!row.client || this.sealed.has(row.missionId + ':' + row.id)) return false;
    const path = transcriptPath(body, row.client);
    if (path && !this.validPath(path))
      throw new InvalidTranscript('Invalid or disallowed transcript_path in SessionStart hook');
    if (launchId !== row.sessionLaunchId || (body.muho_client && body.muho_client !== row.client))
      return false;
    if (body.conversationId && row.client !== 'agy') return false;

    // A second switch may arrive while an earlier lineage lookup is still running.
    // Serialize per launch, re-reading the selection after each preceding report.
    const target = row.missionId + ':' + row.id + ':' + launchId;
    const previous = this.observations.get(target);
    const consume = async () => {
      const latest = this.store.getNodeRow(row.missionId, row.id);
      if (!latest || latest.sessionLaunchId !== launchId || latest.client !== row.client)
        return false;
      return this.applyReport(latest, body, path);
    };
    const pending = previous ? previous.then(consume, consume) : consume();
    this.observations.set(target, pending);
    try {
      return await pending;
    } finally {
      if (this.observations.get(target) === pending) this.observations.delete(target);
    }
  }

  private async applyReport(row: NodeRow, body: Hook, path: string | null) {
    if (!row.client) return false;
    const extension = row.client === 'omp' || row.client === 'pi' || row.client === 'opencode';
    const foreground = extension && body.muho_foreground === true;
    if (extension && !foreground && row.sessionLaunchId) return false;
    if (body.muho_sequence !== undefined && !foreground) return false;
    if (body.muho_viewing_child && body.muho_pending_new) return false;
    const sequence = body.muho_sequence;
    if (
      sequence !== undefined &&
      (typeof sequence !== 'number' ||
        !Number.isSafeInteger(sequence) ||
        sequence <= row.sessionSequence)
    )
      return false;
    if ((row.sessionSequence || foreground) && sequence === undefined) return false;
    if (foreground && body.muho_viewing_child === true) {
      this.hold(row, 'child_view', sequence);
      return false;
    }
    if (foreground && body.muho_pending_new === true) {
      this.commit(row, { id: null, path: null, state: 'pending_new', reason: 'new', sequence });
      return true;
    }
    const id = body.session_id ?? body.conversationId;
    if (!isSessionId(id)) return false;
    if (isInternal(body, id, path, row.client)) return false;
    if (row.client === 'agy' && body.rootConversationId && !body.conversationId) return false;
    const source =
      typeof body.source === 'string' && /^[a-z_]{1,32}$/.test(body.source)
        ? body.source
        : 'legacy';
    const switching = !!row.sessionId && row.sessionId !== id;
    if (switching) {
      if (!['startup', 'new', 'resume', 'clear', 'fork', 'switch', 'legacy'].includes(source))
        return false;
      if (
        row.sessionLaunchId &&
        source === 'legacy' &&
        !body.rootConversationId &&
        !foreground &&
        row.client !== 'agy'
      )
        return false;
      if (extension && (!foreground || !['new', 'resume', 'fork', 'switch'].includes(source)))
        return false;
      if (
        body.previous_session_id &&
        body.previous_session_id !== row.sessionId &&
        !sessionDeliveryBlocked(row.sessionBindingState) &&
        sequence === undefined
      )
        return false;
    }
    const target = row.missionId + ':' + row.id;
    if (row.sessionBindingState === 'invalid_child' && id === row.sessionId) return false;
    if (row.client === 'agy' && !body.rootConversationId && !body.root_conversation_id) {
      const role = await agySessionRole(
        { ...this.context(row, id), transcriptPath: path },
        this.hc,
      );
      if (role === 'child') return false;
      if (role === 'unknown' && row.sessionId !== id) {
        if (this.isCurrent(row))
          this.legacyCandidates.set(target, { launch: row.sessionLaunchId, id, path });
        // Legacy AGY needs the injected Node instructions before the first user turn exists.
        return !row.sessionId;
      }
    } else if (
      id !== row.sessionId &&
      (row.client === 'mcode' || (row.client === 'omp' && !foreground))
    ) {
      if (await isKnownChildSession({ ...this.context(row, id), transcriptPath: path }, this.hc))
        return false;
    }
    const current = this.store.getNodeRow(row.missionId, row.id);
    if (
      !current ||
      current.sessionLaunchId !== row.sessionLaunchId ||
      current.client !== row.client
    )
      return false;
    this.legacyCandidates.delete(target);
    if (this.occupied(current, id)) {
      this.hold(current, 'conflict', sequence);
      return false;
    }
    this.commit(current, {
      id,
      path: path ?? (id === current.sessionId ? current.rolloutPath : null),
      state: 'confirmed',
      reason: source,
      sequence,
    });
    return true;
  }

  /** Background lookups can repair a missing path, never choose a different session. */
  async refresh(row: NodeRow): Promise<boolean> {
    if (row.sessionYamlPending) this.repairProjection(row.missionId, row.id);
    const target = row.missionId + ':' + row.id;
    const pending = this.legacyCandidates.get(target);
    if (row.client === 'agy' && pending && pending.launch === row.sessionLaunchId) {
      const role = await agySessionRole(
        { ...this.context(row, pending.id), transcriptPath: pending.path },
        this.hc,
      );
      if (!this.isCurrent(row) || this.legacyCandidates.get(target) !== pending) return false;
      if (role !== 'unknown') this.legacyCandidates.delete(target);
      if (role === 'root') {
        if (this.occupied(row, pending.id)) this.hold(row, 'conflict');
        else
          return this.commit(row, {
            id: pending.id,
            path: pending.path,
            state: 'confirmed',
            reason: 'legacy',
          });
      }
    }
    if (!row.client || !row.sessionId || sessionDeliveryBlocked(row.sessionBindingState))
      return false;
    if (row.rolloutPath || row.client === 'opencode') return false;
    const ctx = this.context(row, row.sessionId);
    const generation = this.mirror.getBindGeneration(row.missionId, row.id);
    const found = await getHarnessAdapter(ctx.node.agent!.client).discoverSessionFallback(
      ctx,
      this.hc,
    );
    if (
      generation !== this.mirror.getBindGeneration(row.missionId, row.id) ||
      found?.sessionId !== row.sessionId ||
      !found.logPath ||
      !this.validPath(found.logPath)
    )
      return false;
    return this.commit(row, {
      id: row.sessionId,
      path: found.logPath,
      state: row.sessionBindingState,
      reason: 'path',
    });
  }

  async validateLegacy(row: NodeRow) {
    if (
      row.sessionBindingState ||
      !row.sessionId ||
      !row.client ||
      this.isChanging(row.missionId, row.id)
    )
      return;
    const target = row.missionId + ':' + row.id;
    this.legacyChecks.add(target);
    try {
      await this.inspectLegacy(row);
    } finally {
      this.legacyChecks.delete(target);
    }
  }

  private async inspectLegacy(row: NodeRow) {
    if (!row.sessionId) return;
    if (this.occupied(row, row.sessionId)) {
      this.hold(row, 'conflict');
      return;
    }
    const ctx = this.context(row, row.sessionId);
    const child = await isKnownChildSession({ ...ctx, transcriptPath: row.rolloutPath }, this.hc);
    if (child) this.hold(row, 'invalid_child');
  }

  async checkTarget(row: NodeRow, id: string | null, explicit = false): Promise<string | null> {
    if (
      !explicit &&
      (row.sessionBindingState === 'conflict' || row.sessionBindingState === 'invalid_child')
    ) {
      throw new SessionConflict('Select a confirmed main session or start a new session.');
    }
    if (!id) return null;
    if (this.occupied(row, id)) {
      if (row.sessionId === id) this.hold(row, 'conflict');
      throw new SessionConflict('Session already belongs to another node.');
    }
    const ctx = this.context(row, id);
    const path = id === row.sessionId ? row.rolloutPath : null;
    const child = await isKnownChildSession({ ...ctx, transcriptPath: path }, this.hc);
    this.assertCurrent(row);
    if (child) {
      if (row.sessionId === id) this.hold(row, 'invalid_child');
      throw new SessionConflict(
        'The selected ID belongs to a child session. Select the main session ID.',
      );
    }
    if (!explicit) return path;
    const target = await getHarnessAdapter(ctx.node.agent!.client).discoverSessionFallback(
      ctx,
      this.hc,
    );
    this.assertCurrent(row);
    if (target?.sessionId !== id || (target.logPath && !this.validPath(target.logPath))) {
      throw new SessionConflict(
        'Could not verify a main session with this ID in the node workspace.',
      );
    }
    return target.logPath || null;
  }

  select(row: NodeRow, id: string, path: string | null) {
    if (this.occupied(row, id))
      throw new SessionConflict('Session already belongs to another node.');
    this.commit(row, { id, path, state: 'confirmed', reason: 'operator' });
  }
}
