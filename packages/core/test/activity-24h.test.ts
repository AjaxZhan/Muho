import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import {
  ACTIVITY_HOUR_MS,
  GLOBAL_ACTIVITY_MISSION_ID,
  hourBucketStart,
  MissionStore,
  MuhoDaemon,
  openMuhoDatabase,
} from '../src/index.ts';
import {
  clearSessionActivityCache,
  getSessionActivityCacheStats,
  pruneSessionActivityCache,
  SESSION_ACTIVITY_CACHE_MAX_ENTRIES,
} from '../src/storage/mission-store.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('24h activity rollup ledger', () => {
  test('splits continuous working spans across UTC hour boundaries and filters by mission', () => {
    const dir = makeTempDir('muho-activity-');
    const handle = openMuhoDatabase(':memory:');
    try {
      const store = new MissionStore({ muhoHome: dir, db: handle.db });
      const baseHour = hourBucketStart(Date.UTC(2026, 11, 21, 10, 0, 0));
      // 09:50 -> 10:15 (10 min in 09:00 bucket, 15 min in 10:00 bucket)
      store.recordActivitySpan('m-alpha', baseHour - 10 * 60_000, baseHour + 15 * 60_000);
      store.recordActivitySpan(
        GLOBAL_ACTIVITY_MISSION_ID,
        baseHour + 5 * 60_000,
        baseHour + 25 * 60_000,
      );
      store.recordActivityDelta({
        missionId: 'm-alpha',
        ts: baseHour + 1_000,
        runs: 2,
        retries: 1,
      });

      const globalSummary = store.getActivity24h({ nowTs: baseHour + 30 * 60_000 });
      expect(globalSummary.buckets).toHaveLength(24);
      expect(globalSummary.totals.busyMs).toBe(45 * 60_000);
      expect(globalSummary.totals.runs).toBe(2);
      expect(globalSummary.totals.retries).toBe(1);

      const h09 = globalSummary.buckets[22]!;
      const h10 = globalSummary.buckets[23]!;
      expect(h09.busyMs).toBe(10 * 60_000);
      expect(h10.busyMs).toBe(35 * 60_000);

      // Mission filter isolates m-alpha and overlays live span
      const alphaSummary = store.getActivity24h({
        missionId: 'm-alpha',
        nowTs: baseHour + 30 * 60_000,
        liveSpans: [
          { missionId: 'm-alpha', sinceTs: baseHour + 20 * 60_000 },
          { missionId: 'm-other', sinceTs: baseHour + 10 * 60_000 },
        ],
      });
      expect(alphaSummary.totals.busyMs).toBe(35 * 60_000);
      expect(alphaSummary.buckets[23]!.busyMs).toBe(25 * 60_000);
    } finally {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('appendEvent updates rollup buckets while ignoring terminal.read noise and backfill runs once', () => {
    const dir = makeTempDir('muho-activity-ev-');
    const handle = openMuhoDatabase(':memory:');
    try {
      const store = new MissionStore({ muhoHome: dir, db: handle.db });
      const now = Date.now();
      handle.sqlite
        .query(
          'INSERT INTO missions (id, name, root_path, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run('m1', 'M1', join(dir, 'missions', 'm1'), 'active', now, now);

      const bTs = hourBucketStart(now);
      // Insert historical events directly before backfill
      handle.sqlite
        .query(
          'INSERT INTO events (id, mission_id, ts, actor_node, target_node, kind, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run('EV-1', 'm1', bTs - ACTIVITY_HOUR_MS + 1000, 'a', 'b', 'message.delivered', '{}');
      handle.sqlite
        .query(
          'INSERT INTO events (id, mission_id, ts, actor_node, target_node, kind, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run('EV-2', 'm1', bTs - ACTIVITY_HOUR_MS + 2000, 'a', 'b', 'terminal.read', '{}');
      handle.sqlite
        .query(
          'INSERT INTO events (id, mission_id, ts, actor_node, target_node, kind, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run('EV-3', 'm1', bTs - ACTIVITY_HOUR_MS + 3000, 'a', null, 'node.interrupted', '{}');
      handle.sqlite
        .query(
          'INSERT INTO superagent_entries (id, role, kind, visibility, content, focus_mission_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run('SAE-1', 'assistant', 'chat', 'visible', 'ok', null, bTs - ACTIVITY_HOUR_MS + 4000);

      expect(store.backfillActivityFromEventsIfEmpty(now)).toBe(3);
      // Second call is a no-op once rollup has data
      expect(store.backfillActivityFromEventsIfEmpty(now)).toBe(0);

      // Live appendEvent increments immediately and ignores terminal.read
      store.appendEvent({ missionId: 'm1', actorNode: 'a', kind: 'terminal.read', payload: {} });
      store.appendEvent({
        missionId: 'm1',
        actorNode: 'a',
        targetNode: 'b',
        kind: 'message.delivery_error',
        payload: {},
      });

      const summary = store.getActivity24h({ nowTs: now });
      expect(summary.totals.events).toBe(4);
      expect(summary.totals.runs).toBe(2);
      expect(summary.totals.retries).toBe(1);
      expect(summary.totals.errors).toBe(1);
    } finally {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reconstructs accurate busy time and user turns from local session mirrors without double counting', () => {
    const dir = makeTempDir('muho-activity-mirror-');
    const handle = openMuhoDatabase(':memory:');
    try {
      const store = new MissionStore({ muhoHome: dir, db: handle.db });
      const now = Date.now();
      const baseHour = hourBucketStart(now);
      const t1 = new Date(baseHour - 2 * ACTIVITY_HOUR_MS + 10 * 60_000).toISOString();
      const t2 = new Date(baseHour - 2 * ACTIVITY_HOUR_MS + 14 * 60_000).toISOString();
      // Gap > 5 min must NOT count as busy time
      const t3 = new Date(baseHour - 2 * ACTIVITY_HOUR_MS + 35 * 60_000).toISOString();
      const t4 = new Date(baseHour - 1 * ACTIVITY_HOUR_MS + 2 * 60_000).toISOString();
      const t3b = new Date(baseHour - 2 * ACTIVITY_HOUR_MS + 58 * 60_000).toISOString();

      const sessDir = join(dir, 'missions', 'm-mirror', 'sessions');
      mkdirSync(sessDir, { recursive: true });
      writeFileSync(
        join(sessDir, 's1.jsonl'),
        [
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: t1 }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: t2 }),
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: t3 }),
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: t3b }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: t4 }),
        ].join('\n'),
        'utf8',
      );

      // DB already recorded 2m in the -2h bucket (smaller than mirror's 6m) -> max keeps 6m
      store.recordActivitySpan(
        'm-mirror',
        baseHour - 2 * ACTIVITY_HOUR_MS,
        baseHour - 2 * ACTIVITY_HOUR_MS + 2 * 60_000,
      );

      const summary = store.getActivity24h({ missionId: 'm-mirror', nowTs: now });
      expect(summary.buckets[21]!.busyMs).toBe(6 * 60_000);
      expect(summary.buckets[22]!.busyMs).toBe(2 * 60_000);
      expect(summary.totals.runs).toBe(3);
      expect(summary.totals.events).toBe(5);
    } finally {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('GET /api/ui/activity/24h returns 24 ordered buckets with auth', async () => {
    const dir = makeTempDir('muho-activity-api-');
    const daemon = new MuhoDaemon({
      muhoHome: dir,
      hc: new MockHcClient(),
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    try {
      const res = await fetch(`${info.url}/api/ui/activity/24h`, {
        headers: { Authorization: `Bearer ${info.token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        buckets: unknown[];
        totals: { busyMs: number; runs: number; retries: number; errors: number; events: number };
      };
      expect(body.buckets).toHaveLength(24);
      expect(body.totals.busyMs).toBe(0);
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('OPT-4: sessionActivityCache evicts entries past the 24h active window and enforces LRU capacity limit', () => {
    const dir = makeTempDir('muho-activity-cache-');
    const handle = openMuhoDatabase(':memory:');
    clearSessionActivityCache();
    try {
      const store = new MissionStore({ muhoHome: dir, db: handle.db });
      const baseHour = hourBucketStart(Date.UTC(2026, 11, 22, 12, 0, 0));
      const sessDir = join(dir, 'missions', 'm-cache', 'sessions');
      mkdirSync(sessDir, { recursive: true });

      const writeMirror = (name: string, tsMs: number) => {
        const filePath = join(sessDir, name);
        const t1 = new Date(tsMs - 60_000).toISOString();
        const t2 = new Date(tsMs).toISOString();
        writeFileSync(
          filePath,
          [
            JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: t1 }),
            JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: t2 }),
          ].join('\n'),
          'utf8',
        );
        const at = new Date(tsMs);
        utimesSync(filePath, at, at);
        return filePath;
      };

      // 1) Window expiration: file from 20h ago is cached now, then evicted once nowTs advances by 6h
      const oldPath = writeMirror('old.jsonl', baseHour - 20 * ACTIVITY_HOUR_MS);
      const freshPath = writeMirror('fresh.jsonl', baseHour - 2 * ACTIVITY_HOUR_MS);

      const s1 = store.getActivity24h({ missionId: 'm-cache', nowTs: baseHour + 10_000 });
      expect(s1.totals.runs).toBe(2);
      expect(getSessionActivityCacheStats().keys).toContain(oldPath);
      expect(getSessionActivityCacheStats().keys).toContain(freshPath);

      // Advance 6 hours -> oldPath (26h old) falls outside the 24h window and is pruned from cache
      const s2 = store.getActivity24h({
        missionId: 'm-cache',
        nowTs: baseHour + 6 * ACTIVITY_HOUR_MS + 10_000,
      });
      expect(s2.totals.runs).toBe(1);
      expect(getSessionActivityCacheStats().keys).not.toContain(oldPath);
      expect(getSessionActivityCacheStats().keys).toContain(freshPath);

      // 2) LRU capacity limit: scanning > SESSION_ACTIVITY_CACHE_MAX_ENTRIES active files caps cache size
      clearSessionActivityCache();
      const totalFiles = SESSION_ACTIVITY_CACHE_MAX_ENTRIES + 12;
      const createdPaths: string[] = [];
      for (let i = 0; i < totalFiles; i += 1) {
        const name = `s-${String(i).padStart(4, '0')}.jsonl`;
        createdPaths.push(writeMirror(name, baseHour - 1_000));
      }
      // Remove the two earlier files so only numbered files exist
      rmSync(oldPath, { force: true });
      rmSync(freshPath, { force: true });

      const summary = store.getActivity24h({ missionId: 'm-cache', nowTs: baseHour + 10_000 });
      expect(summary.totals.runs).toBe(totalFiles);
      const stats = getSessionActivityCacheStats();
      expect(stats.size).toBe(SESSION_ACTIVITY_CACHE_MAX_ENTRIES);

      // 3) Explicit pruneSessionActivityCache respects custom maxEntries and preserves MRU order
      const mruTail = stats.keys.slice(-5);
      const evicted = pruneSessionActivityCache(baseHour - 24 * ACTIVITY_HOUR_MS, 5);
      expect(evicted).toBe(SESSION_ACTIVITY_CACHE_MAX_ENTRIES - 5);
      expect(getSessionActivityCacheStats().keys).toEqual(mruTail);
    } finally {
      clearSessionActivityCache();
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
