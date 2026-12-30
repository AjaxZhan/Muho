import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

function countFileLines(filePath: string): number {
  if (!existsSync(filePath)) return 0;
  try {
    const content = readFileSync(filePath, 'utf8');
    if (!content) return 0;
    const lines = content.split('\n');
    return content.endsWith('\n') ? lines.length - 1 : lines.length;
  } catch {
    return 0;
  }
}

function sniffClientFromJsonl(raw: string): HarnessClient | null {
  const firstLines = raw.split('\n').slice(0, 5);
  for (const line of firstLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj.type === 'title' && obj.v === 1) return 'omp';
      if (obj.type === 'session' && typeof obj.id === 'string') {
        return obj.version === 3 ? 'omp' : 'pi';
      }
      if (obj.type === 'response_item' || obj.type === 'event_msg') return 'codex';
      if (obj.type === 'context.append_message' || obj.type === 'metadata') return 'kimi';
      if (obj.type === 'USER_INPUT' || obj.type === 'PLANNER_RESPONSE') return 'agy';
      if (Array.isArray(obj.parts)) return 'opencode';
      if (
        typeof obj.message_id === 'string' &&
        typeof obj.turn_id === 'string' &&
        obj.message &&
        typeof obj.message === 'object'
      ) {
        return 'mcode';
      }
    } catch {
      // ignore
    }
  }
  return null;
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
  private readonly activeSyncs = new Map<
    string,
    { startGen: number; chunkLimit: number; promise: Promise<SessionMirrorSyncResult | null> }
  >();
  private readonly bindGenerations = new Map<string, number>();
  private readonly turnsCache = new Map<
    string,
    { ino: bigint; size: bigint; mtimeNs: bigint; turns: NormalizedTurn[] }
  >();
  private static readonly MAX_TURNS_CACHE_ENTRIES = 64;

  constructor(options: { store: MissionStore; hc: HcClient }) {
    this.store = options.store;
    this.hc = options.hc;
  }

  getBindGeneration(missionId: string, nodeId: string): number {
    return this.bindGenerations.get(`${missionId}:${nodeId}`) ?? 0;
  }

  private invalidateTurnsCacheForPath(localPath: string): void {
    const prefix = `${localPath}\0`;
    for (const key of this.turnsCache.keys()) {
      if (key.startsWith(prefix)) {
        this.turnsCache.delete(key);
      }
    }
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
    const key = `${options.missionId}:${options.nodeId}`;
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

    const targetChanged =
      !existing ||
      existing.sessionId !== options.sessionId ||
      existing.remotePath !== options.remotePath;
    if (targetChanged) {
      this.bindGenerations.set(key, (this.bindGenerations.get(key) ?? 0) + 1);
    }

    // When re-binding to a session whose local mirror already has lines (e.g. A -> B -> A),
    // resume from existing local line count + 1 instead of duplicating lines from offset 1.
    const existingLocalLines = targetChanged
      ? countFileLines(this.localSessionPath(options.missionId, options.sessionId))
      : 0;
    const nextLineOffset = targetChanged
      ? existingLocalLines + 1
      : (existing?.lineOffset ?? 1);

    this.store.db
      .insert(schema.sessionMirrors)
      .values({
        missionId: options.missionId,
        nodeId: options.nodeId,
        machine: options.machine,
        remotePath: options.remotePath,
        sessionId: options.sessionId,
        lineOffset: nextLineOffset,
        lastSyncedAt: Date.now(),
      })
      .onConflictDoUpdate({
        target: [schema.sessionMirrors.missionId, schema.sessionMirrors.nodeId],
        set: {
          machine: options.machine,
          remotePath: options.remotePath,
          sessionId: options.sessionId,
          lineOffset: nextLineOffset,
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
    const startGen = this.bindGenerations.get(key) ?? 0;
    const active = this.activeSyncs.get(key);
    if (active && active.startGen === startGen && active.chunkLimit === chunkLimit) {
      return active.promise;
    }

    const prev = this.syncLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.syncLocks.set(key, tail);

    let runPromise!: Promise<SessionMirrorSyncResult | null>;
    runPromise = (async (): Promise<SessionMirrorSyncResult | null> => {
      await prev;
      try {
        return await this.syncNodeSessionUnlocked(missionId, nodeId, chunkLimit);
      } finally {
        release();
        if (this.syncLocks.get(key) === tail) {
          this.syncLocks.delete(key);
        }
        if (this.activeSyncs.get(key)?.promise === runPromise) {
          this.activeSyncs.delete(key);
        }
      }
    })();

    this.activeSyncs.set(key, { startGen, chunkLimit, promise: runPromise });
    return runPromise;
  }

  private async syncNodeSessionUnlocked(
    missionId: string,
    nodeId: string,
    chunkLimit = 500,
  ): Promise<SessionMirrorSyncResult | null> {
    const key = `${missionId}:${nodeId}`;
    const startGen = this.bindGenerations.get(key) ?? 0;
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
    let rewroteLocal = false;
    const on = mirror.machine !== 'local' ? mirror.machine : undefined;

    try {
      for (let page = 0; page < 50; page++) {
        if ((this.bindGenerations.get(key) ?? 0) !== startGen) {
          break;
        }
        const delta = await this.hc.fileRead({
          on,
          path: mirror.remotePath,
          offset,
          limit: chunkLimit,
        });

        // Abort if bindSession switched this node while fileRead was in flight!
        if ((this.bindGenerations.get(key) ?? 0) !== startGen) {
          return null;
        }

        // Detect in-place rewrite/truncation (e.g. OMP session compaction/rewrite)
        if (offset > 1 && delta.lines > 0 && delta.lines < offset - 1) {
          offset = 1;
          rewroteLocal = true;
          continue;
        }

        if (delta.last < delta.first || delta.text.length === 0) {
          break;
        }

        const redacted = redactSecrets(delta.text);
        const normalizedChunk = redacted.endsWith('\n') ? redacted : `${redacted}\n`;
        if (rewroteLocal && offset === 1) {
          writeFileSync(localPath, normalizedChunk, 'utf8');
          rewroteLocal = false;
        } else {
          appendFileSync(localPath, normalizedChunk, 'utf8');
        }
        this.invalidateTurnsCacheForPath(localPath);

        const count = delta.last - delta.first + 1;
        appendedLines += count;
        offset = delta.last + 1;

        if (offset > delta.lines || count < chunkLimit) {
          break;
        }
      }
    } finally {
      // Only commit lineOffset if the binding did NOT change while syncing
      if (appendedLines > 0 && (this.bindGenerations.get(key) ?? 0) === startGen) {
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
              eq(schema.sessionMirrors.sessionId, mirror.sessionId),
              eq(schema.sessionMirrors.remotePath, mirror.remotePath),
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
    let resolvedClient = (nodeRow?.client as HarnessClient | null) ?? null;
    if (!resolvedClient) {
      const bySessionNode = this.store
        .listNodeRows(missionId)
        .find((n) => n.sessionId === sessionId && n.client);
      if (bySessionNode?.client) {
        resolvedClient = bySessionNode.client as HarnessClient;
      }
    }
    if (!resolvedClient) {
      const archived = this.store.db
        .select({ client: schema.archivedSessions.client })
        .from(schema.archivedSessions)
        .where(
          and(
            eq(schema.archivedSessions.missionId, missionId),
            eq(schema.archivedSessions.sessionId, sessionId),
          ),
        )
        .get();
      if (archived?.client) {
        resolvedClient = archived.client as HarnessClient;
      }
    }

    let fileStat: { ino: bigint; size: bigint; mtimeNs: bigint } | null = null;
    try {
      const st = statSync(localPath, { bigint: true });
      fileStat = { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs };
    } catch {
      fileStat = null;
    }

    const cacheKey = `${localPath}\0${resolvedClient ?? 'auto'}\0${tailTurns}`;
    if (fileStat) {
      const cached = this.turnsCache.get(cacheKey);
      if (
        cached &&
        cached.ino === fileStat.ino &&
        cached.size === fileStat.size &&
        cached.mtimeNs === fileStat.mtimeNs
      ) {
        return { sessionId, turns: cached.turns.slice() };
      }
    }

    const raw = readFileSync(localPath, 'utf8');
    if (!resolvedClient) {
      resolvedClient = sniffClientFromJsonl(raw);
    }
    const adapter = getHarnessAdapter(resolvedClient ?? 'codex');
    const turns = adapter.normalizeSessionTurns(raw, tailTurns);

    if (fileStat) {
      if (this.turnsCache.has(cacheKey)) {
        this.turnsCache.delete(cacheKey);
      } else if (this.turnsCache.size >= SessionMirrorService.MAX_TURNS_CACHE_ENTRIES) {
        const oldestKey = this.turnsCache.keys().next().value;
        if (oldestKey !== undefined) this.turnsCache.delete(oldestKey);
      }
      this.turnsCache.set(cacheKey, {
        ino: fileStat.ino,
        size: fileStat.size,
        mtimeNs: fileStat.mtimeNs,
        turns: turns.slice(),
      });
    }

    return {
      sessionId,
      turns,
    };
  }
}
