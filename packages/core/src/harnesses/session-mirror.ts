import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import type { HarnessClient } from '@muho/shared';
import { and, eq } from 'drizzle-orm';
import * as schema from '../db/schema.ts';
import { type MissionStore, writeAtomicFile } from '../storage/mission-store.ts';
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

type Mirror = typeof schema.sessionMirrors.$inferSelect;
type OnPage = (mirror: Mirror, chunk: string) => void;
type MirrorTarget = Omit<Mirror, 'lineOffset' | 'lastSyncedAt'>;

// Multiple mirror services can share the same store, including archive and daemon callers.
const bindingsByStore = new WeakMap<
  MissionStore,
  {
    generations: Map<string, number>;
    recentMirrors: Map<string, Mirror>;
  }
>();

function mirrorKey(missionId: string, nodeId: string) {
  return and(
    eq(schema.sessionMirrors.missionId, missionId),
    eq(schema.sessionMirrors.nodeId, nodeId),
  );
}

function sameTarget(a: MirrorTarget, b: MirrorTarget): boolean {
  return a.sessionId === b.sessionId && a.remotePath === b.remotePath && a.machine === b.machine;
}

function appendPage(localPath: string, chunk: string): void {
  const fd = openSync(localPath, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    const { size } = fstatSync(fd);
    try {
      appendFileSync(fd, chunk);
    } catch (error) {
      ftruncateSync(fd, size);
      throw error;
    }
  } finally {
    closeSync(fd);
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
  private readonly onPage?: OnPage;
  private readonly syncLocks = new Map<string, Promise<void>>();
  private readonly activeSyncs = new Map<
    string,
    { startGen: number; chunkLimit: number; promise: Promise<SessionMirrorSyncResult | null> }
  >();
  private readonly bindGenerations: Map<string, number>;
  private readonly recentMirrors: Map<string, Mirror>;
  private readonly turnsCache = new Map<
    string,
    { ino: bigint; size: bigint; mtimeNs: bigint; turns: NormalizedTurn[] }
  >();
  private static readonly MAX_CACHE_ENTRIES = 64;

  constructor(options: { store: MissionStore; hc: HcClient; onPage?: OnPage }) {
    this.onPage = options.onPage;
    this.store = options.store;
    this.hc = options.hc;
    const bindings = bindingsByStore.get(this.store) ?? {
      generations: new Map<string, number>(),
      recentMirrors: new Map<string, Mirror>(),
    };
    bindingsByStore.set(this.store, bindings);
    this.bindGenerations = bindings.generations;
    this.recentMirrors = bindings.recentMirrors;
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

  private invalidateBinding(missionId: string, nodeId: string): void {
    const key = `${missionId}:${nodeId}`;
    this.bindGenerations.set(key, this.getBindGeneration(missionId, nodeId) + 1);
    // A new binding need not wait for an old remote read to finish.
    this.syncLocks.delete(key);
    this.activeSyncs.delete(key);
  }

  /** Drop even a stale pointer without touching the node runtime or historical transcript. */
  unbindSession(missionId: string, nodeId: string): void {
    this.store.db.delete(schema.sessionMirrors).where(mirrorKey(missionId, nodeId)).run();
    this.invalidateBinding(missionId, nodeId);
  }

  private currentMirror(missionId: string, nodeId: string): Mirror | undefined {
    const { sessionMirrors: mirrors, nodes } = schema;
    return this.store.db
      .select({ mirror: mirrors })
      .from(mirrors)
      .innerJoin(
        nodes,
        and(
          eq(nodes.missionId, mirrors.missionId),
          eq(nodes.id, mirrors.nodeId),
          eq(nodes.sessionId, mirrors.sessionId),
          eq(nodes.rolloutPath, mirrors.remotePath),
          eq(nodes.hcMachine, mirrors.machine),
        ),
      )
      .where(mirrorKey(missionId, nodeId))
      .get()?.mirror;
  }

  /** Registers or updates the remote rollout path for a node (e.g. from SessionStart hook). */
  bindSession(options: MirrorTarget, deferSessionYaml = false): void {
    const { missionId, nodeId, sessionId, remotePath } = options;
    const localPath = this.localSessionPath(missionId, sessionId);
    const changed = this.store.db.transaction(
      () => {
        const current = this.currentMirror(missionId, nodeId);
        const targetChanged = !current || !sameTarget(current, options);
        // A -> B -> A may resume only a known source. A different path or machine can
        // have the same number of lines but a completely different transcript.
        const previous = targetChanged ? this.recentMirrors.get(localPath) : current;
        const lineOffset =
          previous && sameTarget(previous, options) && existsSync(localPath)
            ? previous.lineOffset
            : 1;
        const row = {
          machine: options.machine,
          remotePath,
          sessionId,
          lineOffset,
          lastSyncedAt: Date.now(),
        };
        this.store.db
          .insert(schema.sessionMirrors)
          .values({ missionId, nodeId, ...row })
          .onConflictDoUpdate({
            target: [schema.sessionMirrors.missionId, schema.sessionMirrors.nodeId],
            set: row,
          })
          .run();
        this.store.patchNodeRuntime(missionId, nodeId, {
          sessionId,
          rolloutPath: remotePath,
          deferSessionYaml,
        });
        return targetChanged || lineOffset !== current?.lineOffset;
      },
      { behavior: 'immediate' },
    );

    if (changed) {
      this.invalidateBinding(missionId, nodeId);
      this.invalidateTurnsCacheForPath(localPath);
    }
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
        if (this.getBindGeneration(missionId, nodeId) !== startGen) return null;
        return await this.syncNodeSessionUnlocked(missionId, nodeId, chunkLimit, startGen);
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
    chunkLimit: number,
    startGen: number,
  ): Promise<SessionMirrorSyncResult | null> {
    const mirror = this.currentMirror(missionId, nodeId);
    if (!mirror) return null;

    const localPath = this.localSessionPath(missionId, mirror.sessionId);
    let offset = Math.max(1, mirror.lineOffset);
    let appendedLines = 0;
    const on = mirror.machine !== 'local' ? mirror.machine : undefined;
    const isCurrent = () => {
      if (this.getBindGeneration(missionId, nodeId) !== startGen) return false;
      const current = this.currentMirror(missionId, nodeId);
      return current && sameTarget(current, mirror) && current.lineOffset === mirror.lineOffset;
    };

    for (let page = 0; page < 50; page++) {
      const delta = await this.hc.fileRead({
        on,
        path: mirror.remotePath,
        offset,
        limit: chunkLimit,
      });
      if (!isCurrent()) return null;

      // An in-place rewrite (e.g. OMP compaction) needs a fresh first page.
      if (offset > 1 && delta.lines > 0 && delta.lines < offset - 1) {
        offset = 1;
        continue;
      }
      if (delta.last < delta.first || delta.text.length === 0) break;

      const redacted = redactSecrets(delta.text);
      const chunk = redacted.endsWith('\n') ? redacted : `${redacted}\n`;
      const progress = { lineOffset: delta.last + 1, lastSyncedAt: Date.now() };
      // Check under the write lock and persist each page's cursor together with
      // its data. A failed write rolls the cursor back before the next retry.
      const committed = this.store.db.transaction(
        () => {
          if (!isCurrent()) return false;
          this.store.db
            .update(schema.sessionMirrors)
            .set(progress)
            .where(mirrorKey(missionId, nodeId))
            .run();
          if (offset === 1) {
            writeAtomicFile(localPath, chunk, { mode: 0o600 });
          } else {
            appendPage(localPath, chunk);
          }
          this.onPage?.(mirror, chunk);
          return true;
        },
        { behavior: 'immediate' },
      );
      if (!committed) return null;
      this.invalidateTurnsCacheForPath(localPath);
      Object.assign(mirror, progress);
      this.recentMirrors.delete(localPath);
      this.recentMirrors.set(localPath, mirror);
      if (this.recentMirrors.size > SessionMirrorService.MAX_CACHE_ENTRIES) {
        const oldestKey = this.recentMirrors.keys().next().value;
        if (oldestKey !== undefined) this.recentMirrors.delete(oldestKey);
      }
      const count = delta.last - delta.first + 1;
      appendedLines += count;
      offset = progress.lineOffset;
      if (offset > delta.lines || count < chunkLimit) break;
    }

    return {
      missionId,
      nodeId,
      sessionId: mirror.sessionId,
      appendedLines,
      lineOffset: mirror.lineOffset,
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
    if ((nodeRow && !nodeRow.sessionId) || !existsSync(localPath)) {
      return { sessionId, turns: [] };
    }
    const owner =
      nodeRow ??
      this.store.listNodeRows(missionId).find((n) => n.sessionId === sessionId && n.client);
    // Hide the previous file for both node and raw session lookups until its
    // replacement source has supplied a first page.
    if (owner && this.currentMirror(missionId, owner.id)?.lineOffset === 1) {
      return { sessionId, turns: [] };
    }
    let resolvedClient = (owner?.client as HarnessClient | null) ?? null;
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
      } else if (this.turnsCache.size >= SessionMirrorService.MAX_CACHE_ENTRIES) {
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
