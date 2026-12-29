import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { openMuhoDatabase } from '../src/db/index.ts';
import {
  isValidCompletionId,
  reduceCompletionBatch,
  reduceCompletionIntent,
} from '../src/daemon/completion-state.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';

const cleanupDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function makeTmpDir(prefix = 'muho-done-seen-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d) await d.stop();
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Done/Seen completion identity reducer, DB migration, and Daemon P0/P1 contracts', () => {
  test('pure reducer handles all 8 Harness patterns, Agy blocked<->done jitter, synthetic working, and reset', () => {
    expect(isValidCompletionId('cmp_abc_123')).toBe(true);
    expect(isValidCompletionId('')).toBe(false);
    expect(isValidCompletionId('  ')).toBe(false);
    expect(isValidCompletionId('a'.repeat(129))).toBe(false);
    expect(isValidCompletionId('has space')).toBe(false);
    expect(isValidCompletionId(null)).toBe(false);

    // Real live working clears; first live done mints; duplicate done / blocked / idle keep
    expect(
      reduceCompletionIntent('cmp_1', {
        kind: 'hc_live',
        live: true,
        shellFallback: false,
        status: 'working',
      }),
    ).toEqual({ type: 'clear' });
    expect(
      reduceCompletionIntent(null, {
        kind: 'hc_live',
        live: true,
        shellFallback: false,
        status: 'done',
      }),
    ).toEqual({ type: 'mint' });
    expect(
      reduceCompletionIntent('cmp_1', {
        kind: 'hc_live',
        live: true,
        shellFallback: false,
        status: 'done',
      }),
    ).toEqual({ type: 'keep' });
    // Agy blocked -> done jitter on same turn keeps cmp_1 intact
    expect(
      reduceCompletionIntent('cmp_1', {
        kind: 'hc_live',
        live: true,
        shellFallback: false,
        status: 'blocked',
      }),
    ).toEqual({ type: 'keep' });
    // Synthetic working never clears or mints
    expect(reduceCompletionIntent('cmp_1', { kind: 'synthetic' })).toEqual({ type: 'keep' });
    // Non-live / shell fallback never mints
    expect(
      reduceCompletionIntent(null, {
        kind: 'hc_live',
        live: false,
        shellFallback: false,
        status: 'done',
      }),
    ).toEqual({ type: 'keep' });
    expect(
      reduceCompletionIntent(null, {
        kind: 'hc_live',
        live: true,
        shellFallback: true,
        status: 'done',
      }),
    ).toEqual({ type: 'keep' });
    // Explicit new execution resets
    expect(reduceCompletionIntent('cmp_1', { kind: 'reset' })).toEqual({ type: 'clear' });

    // Cache-miss batch [working, done] rotates existing cmp_1 into a fresh mint
    expect(
      reduceCompletionBatch('cmp_1', [
        { kind: 'hc_live', live: true, shellFallback: false, status: 'working' },
        { kind: 'hc_live', live: true, shellFallback: false, status: 'done' },
      ]),
    ).toEqual({ type: 'rotate' });
  });

  test('SQLite migration assigns unique short IDs (<128 chars) for 60+60 char keys, handles partial migrations, and never overwrites seen on reopen', () => {
    const dir = makeTmpDir();
    const dbPath = join(dir, 'legacy.db');
    const longMissionA = 'm'.repeat(60);
    const longNodeA = 'n'.repeat(60);

    // Simulate a legacy DB without completion_id / seen_completion_id (and colliding concat names)
    const raw = new Database(dbPath, { create: true });
    raw.exec(`
      CREATE TABLE missions (id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE nodes (
        id TEXT NOT NULL,
        mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
        parent_id TEXT,
        description TEXT NOT NULL DEFAULT '',
        hc_machine TEXT NOT NULL,
        hc_space TEXT NOT NULL,
        hc_tag TEXT NOT NULL,
        hc_address TEXT,
        workspace_path TEXT NOT NULL,
        effective_workspace_path TEXT,
        isolation TEXT NOT NULL DEFAULT 'none',
        inherit_from TEXT,
        client TEXT,
        config_json TEXT,
        session_id TEXT,
        rollout_path TEXT,
        reconcile_state TEXT NOT NULL DEFAULT 'synced',
        hc_status TEXT,
        last_turn INTEGER NOT NULL DEFAULT 0,
        base_tree_ref TEXT,
        last_turn_tree_ref TEXT,
        completion_id TEXT
      );
      CREATE UNIQUE INDEX nodes_mission_id_idx ON nodes (mission_id, id);
      INSERT INTO missions (id, name, root_path, created_at, updated_at) VALUES
        ('${longMissionA}', 'Long', '/tmp/a', 1, 1),
        ('a_b', 'AB', '/tmp/ab', 1, 1),
        ('a', 'A', '/tmp/a2', 1, 1);
      INSERT INTO nodes (id, mission_id, hc_machine, hc_space, hc_tag, workspace_path, hc_status) VALUES
        ('${longNodeA}', '${longMissionA}', 'local', 's', 't', '/tmp', 'done'),
        ('c', 'a_b', 'local', 's', 't', '/tmp', 'done'),
        ('b_c', 'a', 'local', 's', 't', '/tmp', 'done'),
        ('idle-node', 'a', 'local', 's', 't', '/tmp', 'idle');
    `);
    raw.close();

    // Open with openMuhoDatabase: adds missing seen_completion_id and runs idempotent short-ID backfill
    const h1 = openMuhoDatabase(dbPath);
    const rows = h1.sqlite
      .query('SELECT mission_id, id, hc_status, completion_id, seen_completion_id FROM nodes')
      .all() as Array<{
      mission_id: string;
      id: string;
      hc_status: string;
      completion_id: string | null;
      seen_completion_id: string | null;
    }>;

    const longRow = rows.find((r) => r.mission_id === longMissionA && r.id === longNodeA);
    const abRow = rows.find((r) => r.mission_id === 'a_b' && r.id === 'c');
    const aRow = rows.find((r) => r.mission_id === 'a' && r.id === 'b_c');
    const idleRow = rows.find((r) => r.id === 'idle-node');

    expect(longRow?.completion_id).toBeTruthy();
    expect(isValidCompletionId(longRow?.completion_id)).toBe(true);
    expect((longRow?.completion_id ?? '').length).toBeLessThan(32);
    expect(longRow?.seen_completion_id).toBeNull();
    expect(abRow?.completion_id).toBeTruthy();
    expect(aRow?.completion_id).toBeTruthy();
    expect(abRow?.completion_id).not.toBe(aRow?.completion_id);
    expect(idleRow?.completion_id).toBeNull();

    // Acknowledge one migrated node and reopen DB: seen_completion_id must stay intact
    h1.sqlite
      .query('UPDATE nodes SET seen_completion_id = completion_id WHERE mission_id = ?1 AND id = ?2')
      .run('a_b', 'c');
    h1.close();

    const h2 = openMuhoDatabase(dbPath);
    const reopened = h2.sqlite
      .query('SELECT completion_id, seen_completion_id FROM nodes WHERE mission_id = ?1 AND id = ?2')
      .get('a_b', 'c') as { completion_id: string; seen_completion_id: string } | null;
    expect(reopened?.completion_id).toBe(abRow?.completion_id ?? undefined);
    expect(reopened?.seen_completion_id).toBe(abRow?.completion_id ?? undefined);
    h2.close();
  });

  test('Daemon P0-A, P0-B, Agy jitter, and /seen API atomic matching & auth boundaries', async () => {
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: makeTmpDir(),
      hc,
      enableBackgroundLoops: false,
      blockedDebounceMs: 0,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const cwd = makeTmpDir();
    const term = await hc.terminalRun({
      cwd,
      labels: { 'muho.managed': '1', 'muho.mission': 'M1', 'muho.node': 'agy-dev' },
    });

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'M1', name: 'M1', background: '' },
        nodes: [
          {
            id: 'agy-dev',
            parent: null,
            description: 'Agy Dev',
            hc: { machine: 'local', space: 'M1', tag: 'agy-dev', address: term.address },
            workspace: { path: cwd, isolation: 'none' },
            agent: { client: 'agy', session_id: null, role: 'dev' },
          },
        ],
      }),
    );
    daemon.store.patchNodeRuntime('M1', 'agy-dev', {
      address: term.address,
      reconcileState: 'synced',
    });

    const internal = daemon as unknown as {
      handleHcEvent(ev: {
        type: string;
        terminal: string;
        data?: Record<string, unknown>;
      }): Promise<void>;
      terminalAddrToNode: Map<string, { missionId: string; nodeId: string }>;
      buildMissionSnapshot(
        missionId: string,
        liveTerminals?: unknown[],
        options?: { liveQueried?: boolean },
      ): {
        daemon_instance_id: string;
        nodes: Array<{
          id: string;
          completion_id: string | null;
          seen_completion_id: string | null;
          completion_pending: boolean;
          status_version: number;
        }>;
      };
    };

    // 1. Fast-path working -> done mints C1; subsequent full terminalGet with bumped turn keeps C1
    internal.terminalAddrToNode.set(term.address, { missionId: 'M1', nodeId: 'agy-dev' });
    term.status = { app: 'antigravity', state: 'working' };
    await internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: term.status },
    });
    expect(daemon.store.getNodeRow('M1', 'agy-dev')?.completionId).toBeNull();

    term.status = { app: 'antigravity', state: 'done' };
    await internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: term.status },
    });
    const c1 = daemon.store.getNodeRow('M1', 'agy-dev')?.completionId;
    expect(c1).toBeTruthy();

    // Full terminalGet catch-up with higher turn must NOT mint a second ID
    term.turn = 6;
    await internal.handleHcEvent({
      type: 'update',
      terminal: term.address,
    });
    expect(daemon.store.getNodeRow('M1', 'agy-dev')?.completionId).toBe(c1);

    // 2. HTTP /seen API validation, auth boundaries, atomic ack, idempotent repeat, stale rejection
    const opHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${info.token}`,
    };
    const badRes = await fetch(`${info.url}/api/ui/missions/M1/nodes/agy-dev/seen`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({ completionId: '' }),
    });
    expect(badRes.status).toBe(400);

    // Managed Node token is rejected (403)
    const nodeToken = daemon.auth.issueNodeToken('M1', 'agy-dev');
    const nodeForbidden = await fetch(`${info.url}/api/ui/missions/M1/nodes/agy-dev/seen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${nodeToken}` },
      body: JSON.stringify({ completionId: c1 }),
    });
    expect(nodeForbidden.status).toBe(403);

    // SuperAgent Router token is rejected (403)
    const routerToken = (
      daemon.auth as unknown as { secrets: { superagentToken: string } }
    ).secrets.superagentToken;
    const routerForbidden = await fetch(`${info.url}/api/ui/missions/M1/nodes/agy-dev/seen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${routerToken}` },
      body: JSON.stringify({ completionId: c1 }),
    });
    expect(routerForbidden.status).toBe(403);

    // Valid Operator ack succeeds
    const ackRes = await fetch(`${info.url}/api/ui/missions/M1/nodes/agy-dev/seen`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({ completionId: c1 }),
    });
    expect(ackRes.status).toBe(200);
    const ackJson = (await ackRes.json()) as {
      ok: boolean;
      updated: boolean;
      seenCompletionId: string;
    };
    expect(ackJson.ok).toBe(true);
    expect(ackJson.updated).toBe(true);
    expect(ackJson.seenCompletionId).toBe(c1!);

    // Repeat ack is idempotent
    const repeatRes = await fetch(`${info.url}/api/ui/missions/M1/nodes/agy-dev/seen`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({ completionId: c1 }),
    });
    const repeatJson = (await repeatRes.json()) as {
      ok: boolean;
      updated: boolean;
      alreadySeen?: boolean;
    };
    expect(repeatJson.ok).toBe(true);
    expect(repeatJson.updated).toBe(false);
    expect(repeatJson.alreadySeen).toBe(true);

    // Agy same-turn blocked <-> artifact done jitter keeps C1 and seen=C1 (never re-greens!)
    const artifactScreen =
      '1 artifact · /artifact to review\n────────────\n> \n────────────\n? for shortcuts    auto · Gemini Neon · high\n';
    term.status = { app: 'antigravity', state: 'blocked', kind: 'permission' };
    hc.setScreen(term.address, 'Rendering...');
    await internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: term.status },
    });
    hc.setScreen(term.address, artifactScreen);
    await internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: term.status },
    });
    const afterJitter = daemon.store.getNodeRow('M1', 'agy-dev');
    expect(afterJitter?.completionId).toBe(c1);
    expect(afterJitter?.seenCompletionId).toBe(c1);

    // 3. P0-B Counterexample #2: cache-miss `working` falling through to terminalGet reading later `done` STILL mints C2!
    internal.terminalAddrToNode.delete(term.address);
    term.status = { app: 'antigravity', state: 'done' };
    term.turn = 7;
    await internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: { app: 'antigravity', state: 'working' } },
    });
    const c2 = daemon.store.getNodeRow('M1', 'agy-dev')?.completionId;
    expect(c2).toBeTruthy();
    expect(c2).not.toBe(c1);
    expect(daemon.store.getNodeRow('M1', 'agy-dev')?.seenCompletionId).toBeNull();

    // Old C1 ack is now stale and must NOT clear C2!
    const staleRes = await fetch(`${info.url}/api/ui/missions/M1/nodes/agy-dev/seen`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({ completionId: c1 }),
    });
    const staleJson = (await staleRes.json()) as { ok: boolean; stale?: boolean; completionId: string };
    expect(staleJson.ok).toBe(false);
    expect(staleJson.stale).toBe(true);
    expect(staleJson.completionId).toBe(c2!);
    expect(daemon.store.getNodeRow('M1', 'agy-dev')?.seenCompletionId).toBeNull();

    // 4. P0-B Counterexample #3: queued snapshot probe superseded by newer working->done does NOT double-mint
    const probeP = internal.handleHcEvent({ type: 'snapshot', terminal: term.address });
    const workP = internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: { app: 'antigravity', state: 'working' } },
    });
    const doneP = internal.handleHcEvent({
      type: 'status',
      terminal: term.address,
      data: { status: { app: 'antigravity', state: 'done' } },
    });
    await Promise.all([probeP, workP, doneP]);
    const c3 = daemon.store.getNodeRow('M1', 'agy-dev')?.completionId;
    expect(c3).toBeTruthy();
    expect(c3).not.toBe(c2);

    // 5. P0-A: buildMissionSnapshot with mismatched-address live terminal marks completion_pending=true & completion_id=null
    const staleAddressSnap = internal.buildMissionSnapshot(
      'M1',
      [
        {
          ...term,
          address: 'old-stale-addr',
          status: { app: 'antigravity', state: 'done' },
        },
      ],
      { liveQueried: true },
    );
    const snapNode = staleAddressSnap.nodes.find((n) => n.id === 'agy-dev');
    expect(snapNode?.completion_pending).toBe(true);
    expect(snapNode?.completion_id).toBeNull();

    // Exact matching live terminal exposes committed completion_id cleanly
    const exactSnap = internal.buildMissionSnapshot('M1', [term], { liveQueried: true });
    const exactNode = exactSnap.nodes.find((n) => n.id === 'agy-dev');
    expect(exactNode?.completion_pending).toBe(false);
    expect(exactNode?.completion_id).toBe(c3!);
    expect(exactSnap.daemon_instance_id).toBe(daemon.daemonInstanceId);
  });
});
