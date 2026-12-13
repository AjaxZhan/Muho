import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import type { HarnessClient } from '@muho/shared';
import { and, eq } from 'drizzle-orm';
import * as schema from '../db/schema.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import { redactSecrets } from '../storage/redact.ts';
import { getHarnessAdapter, type NormalizedTurn } from './index.ts';

export interface SessionMirrorSyncResult {
  missionId: string;
  nodeId: string;
  sessionId: string;
  appendedLines: number;
  lineOffset: number;
  localPath: string;
}

/**
 * Incremental 1-based `line_offset` session transcript mirror
 * (docs/architecture/04-harness-and-muho-skill.md §2.5).
 *
 * Uses `hc file.read({ on, path, offset, limit: 500 })` to pull only new JSONL lines
 * across machines, redacts secrets, and appends them to
 * `.muho/missions/<id>/sessions/<session_id>.jsonl`.
 */
export class SessionMirrorService {
  private readonly store: MissionStore;
  private readonly hc: HcClient;
  private readonly syncLocks = new Map<string, Promise<void>>();

  constructor(options: { store: MissionStore; hc: HcClient }) {
    this.store = options.store;
    this.hc = options.hc;
  }

  localSessionPath(missionId: string, sessionId: string): string {
    const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_');
    return join(this.store.missionSessionsDir(missionId), `${safeId}.jsonl`);
  }

  /** Registers or updates the remote rollout path for a node (e.g. from SessionStart hook). */
  bindSession(options: {
    missionId: string;
    nodeId: string;
    machine: string;
    sessionId: string;
    remotePath: string;
  }): void {
    const existing = this.store.db
      .select()
      .from(schema.sessionMirrors)
      .where(
        and(
          eq(schema.sessionMirrors.missionId, options.missionId),
          eq(schema.sessionMirrors.nodeId, options.nodeId),
        ),
      )
      .get();

    const resetOffset =
      existing &&
      (existing.sessionId !== options.sessionId || existing.remotePath !== options.remotePath);

    this.store.db
      .insert(schema.sessionMirrors)
      .values({
        missionId: options.missionId,
        nodeId: options.nodeId,
        machine: options.machine,
        remotePath: options.remotePath,
        sessionId: options.sessionId,
        lineOffset: 1,
        lastSyncedAt: Date.now(),
      })
      .onConflictDoUpdate({
        target: [schema.sessionMirrors.missionId, schema.sessionMirrors.nodeId],
        set: {
          machine: options.machine,
          remotePath: options.remotePath,
          sessionId: options.sessionId,
          lineOffset: resetOffset ? 1 : (existing?.lineOffset ?? 1),
          lastSyncedAt: Date.now(),
        },
      })
      .run();

    this.store.patchNodeRuntime(options.missionId, options.nodeId, {
      sessionId: options.sessionId,
      rolloutPath: options.remotePath,
    });
  }

  /** Pulls all new lines from `line_offset` in chunks of 500 lines and appends redacted JSONL. */
  async syncNodeSession(
    missionId: string,
    nodeId: string,
    chunkLimit = 500,
  ): Promise<SessionMirrorSyncResult | null> {
    const key = `${missionId}:${nodeId}`;
    const prev = this.syncLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.syncLocks.set(key, tail);
    await prev;
    try {
      return await this.syncNodeSessionUnlocked(missionId, nodeId, chunkLimit);
    } finally {
      release();
      if (this.syncLocks.get(key) === tail) {
        this.syncLocks.delete(key);
      }
    }
  }

  private async syncNodeSessionUnlocked(
    missionId: string,
    nodeId: string,
    chunkLimit = 500,
  ): Promise<SessionMirrorSyncResult | null> {
    const mirror = this.store.db
      .select()
      .from(schema.sessionMirrors)
      .where(
        and(
          eq(schema.sessionMirrors.missionId, missionId),
          eq(schema.sessionMirrors.nodeId, nodeId),
        ),
      )
      .get();

    if (!mirror) return null;

    const sessionsDir = this.store.missionSessionsDir(missionId);
    mkdirSync(sessionsDir, { recursive: true });
    const localPath = this.localSessionPath(missionId, mirror.sessionId);

    let offset = Math.max(1, mirror.lineOffset);
    let appendedLines = 0;
    const on = mirror.machine !== 'local' ? mirror.machine : undefined;

    try {
      for (let page = 0; page < 50; page++) {
        const delta = await this.hc.fileRead({
          on,
          path: mirror.remotePath,
          offset,
          limit: chunkLimit,
        });

        if (delta.last < delta.first || delta.text.length === 0) {
          break;
        }

        const redacted = redactSecrets(delta.text);
        const normalizedChunk = redacted.endsWith('\n') ? redacted : `${redacted}\n`;
        appendFileSync(localPath, normalizedChunk, 'utf8');

        const count = delta.last - delta.first + 1;
        appendedLines += count;
        offset = delta.last + 1;

        if (offset > delta.lines || count < chunkLimit) {
          break;
        }
      }
    } finally {
      if (appendedLines > 0) {
        this.store.db
          .update(schema.sessionMirrors)
          .set({
            lineOffset: offset,
            lastSyncedAt: Date.now(),
          })
          .where(
            and(
              eq(schema.sessionMirrors.missionId, missionId),
              eq(schema.sessionMirrors.nodeId, nodeId),
            ),
          )
          .run();
      }
    }

    return {
      missionId,
      nodeId,
      sessionId: mirror.sessionId,
      appendedLines,
      lineOffset: offset,
      localPath,
    };
  }

  /** Reads normalized tail turns from the local mirrored `sessions/<session_id>.jsonl`. */
  readSessionTurns(
    missionId: string,
    nodeOrSessionId: string,
    tailTurns = 10,
  ): { sessionId: string; turns: NormalizedTurn[] } {
    const nodeRow = this.store.getNodeRow(missionId, nodeOrSessionId);
    const sessionId = nodeRow?.sessionId ?? nodeOrSessionId;
    const localPath = this.localSessionPath(missionId, sessionId);
    if (!existsSync(localPath)) {
      return { sessionId, turns: [] };
    }
    const raw = readFileSync(localPath, 'utf8');
    const adapter = getHarnessAdapter((nodeRow?.client as HarnessClient | null) ?? 'codex');
    return {
      sessionId,
      turns: adapter.normalizeSessionTurns(raw, tailTurns),
    };
  }
}
