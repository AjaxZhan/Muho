import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HcClient, HcTerminal } from '@muho/hc-client';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { and, eq } from 'drizzle-orm';
import { MuhoDaemon, SessionMirrorService } from '../src/index.ts';
import * as schema from '../src/db/schema.ts';
import { authorize, liveAgent } from './requirement-fixture.ts';

const tmpDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemons.length > 0) {
    await daemons.pop()?.stop();
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createDaemon(hc: MockHcClient): { daemon: MuhoDaemon; muhoHome: string } {
  const muhoHome = makeTmp('muho-perf-');
  const daemon = new MuhoDaemon({
    muhoHome,
    hc,
    port: 0,
    enableBackgroundLoops: false,
    localHomeDir: makeTmp('muho-perf-home-'),
  });
  daemons.push(daemon);
  return { daemon, muhoHome };
}

it('syncs changed Mission sections and compresses large snapshots independently of PTY traffic', async () => {
  const hc = new MockHcClient();
  const { daemon } = createDaemon(hc);
  const info = await daemon.start(0);
  const get = (path: string, encoding = 'identity') => fetch(info.url + '/api/ui/missions' + path, {
    headers: { Authorization: 'Bearer ' + info.token, 'Accept-Encoding': encoding },
  });
  expect(await (await get('?sync=')).json()).toEqual({ changes: [] });
  daemon.store.createMission(MissionFileSchema.parse({
    mission: { id: 'large', name: 'Large', background: 'Mission context '.repeat(4096) },
    nodes: [],
  }));
  const term = await liveAgent(daemon, hc, 'large', 'worker', 'normal', 'idle');
  const full = await (await get('')).json() as { missions: unknown[] };
  expect((await get('', 'gzip')).headers.get('content-encoding')).toBe('gzip');
  expect((await get('/large', 'gzip;q=0')).headers.has('content-encoding')).toBe(false);
  const initial = await (await get('?sync=', 'gzip')).json() as {
    changes: { cursor: string; patch: unknown }[];
  };
  const first = initial.changes[0]!;
  expect(first.patch).toEqual(full.missions[0]);
  const path = '?sync=' + first.cursor;
  expect(await (await get(path)).json()).toEqual({ changes: [null] });
  hc.setTerminalStatus(term.address, { state: 'working', app: 'codex' });
  const delta = await (await get(path)).json() as {
    changes: { patch: { nodes: Array<{ hc_status: string }> } }[];
  };
  const patch = delta.changes[0]!.patch;
  expect(patch.nodes[0]?.hc_status).toBe('working');
  expect(Object.keys(patch)).toEqual(['nodes']);
});

describe('P0-1: scheduler fast-path skips full board evaluation on node idle/done when disabled', () => {
  it('skips getStatus and per-card requirement queries on node_done when disabled, cancels stale wakeups, and dispatches normally when enabled', async () => {
    const hc = new MockHcClient({ machines: [{ name: 'local', state: 'connected' }] });
    const { daemon, muhoHome } = createDaemon(hc);
    const missionId = 'perf-p01';

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: missionId, name: 'Perf P0-1', background: '' },
        scheduler: {
          enabled: true,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 2,
          max_rework_rounds: 2,
        },
        nodes: [],
      }),
    );

    await liveAgent(daemon, hc, missionId, 'dispatcher', 'dispatcher', 'working');
    await liveAgent(daemon, hc, missionId, 'auditor', 'review', 'idle');
    const workerTerm = await liveAgent(daemon, hc, missionId, 'worker', 'normal', 'working');

    // Populate 20 done cards + 1 approved ready todo card
    for (let i = 1; i <= 20; i++) {
      await daemon.kanban.upsertCard(missionId, {
        id: `KB-${String(i).padStart(2, '0')}`,
        title: `Done card ${i}`,
        status: 'done',
      });
    }
    await daemon.kanban.upsertCard(missionId, {
      id: 'KB-99',
      title: 'Ready todo card',
      status: 'todo',
      priority: 'P0',
    });
    authorize(daemon, missionId, 'KB-99', 'auditor');

    // Queue a pending scheduler wakeup while scheduler is enabled and dispatcher is busy (working)
    const wakeWhileEnabled = daemon.scheduler.evaluateAndWakeDispatcher(missionId, 'seed_wakeup', {
      force: true,
    });
    expect(wakeWhileEnabled.woke).toBe(true);
    expect(wakeWhileEnabled.messageId).toBeTruthy();

    // Verify the wakeup message is currently queued/pending
    const queuedBefore = daemon.delivery
      .listMessages(missionId, 50)
      .find((m) => m.id === wakeWhileEnabled.messageId);
    expect(queuedBefore?.status).toBe('queued');

    // Allow async background delivery flushes from authorize()/seed_wakeup to settle before spying
    await Bun.sleep(25);

    // Now disable scheduling directly in mission.yaml (without calling pause() so the queued wakeup remains to test cancellation)
    daemon.store.updateMissionMeta(missionId, { scheduler: { enabled: false } }, 'user:web');

    const reqGetSpy = spyOn(daemon.kanban.requirements, 'get');
    const getStatusSpy = spyOn(daemon.scheduler, 'getStatus');
    const listCardsSpy = spyOn(daemon.kanban, 'listCards');

    const internal = daemon as unknown as {
      handleHcEvent: (ev: {
        type: 'status' | 'snapshot';
        terminal: string;
        data: Record<string, unknown>;
      }) => Promise<void>;
      terminalAddrToNode: Map<string, { missionId: string; nodeId: string }>;
    };

    // 1. Trigger slow path (cache miss -> terminalGet) with status=done
    workerTerm.status = { state: 'done', msg: 'finished turn' };
    await internal.handleHcEvent({
      type: 'status',
      terminal: workerTerm.address,
      data: { status: { state: 'done', msg: 'finished turn' } },
    });

    // 2. Trigger fast path (cached terminalAddrToNode) with status=idle
    expect(internal.terminalAddrToNode.get(workerTerm.address)).toEqual({
      missionId,
      nodeId: 'worker',
    });
    workerTerm.status = { state: 'idle' };
    await internal.handleHcEvent({
      type: 'status',
      terminal: workerTerm.address,
      data: { status: { state: 'idle' } },
    });

    // Zero per-card requirement queries, zero getStatus scans, zero listCards scans!
    expect(reqGetSpy).toHaveBeenCalledTimes(0);
    expect(getStatusSpy).toHaveBeenCalledTimes(0);
    expect(listCardsSpy).toHaveBeenCalledTimes(0);

    // Pending scheduler wakeup was still cancelled!
    const queuedAfter = daemon.delivery
      .listMessages(missionId, 50)
      .find((m) => m.id === wakeWhileEnabled.messageId);
    expect(queuedAfter?.status).toBe('cancelled');

    // Manual tick still returns full MissionSchedulerStatus even when disabled
    const manualTick = daemon.scheduler.evaluateAndWakeDispatcher(missionId, 'manual_tick', {
      force: true,
    });
    expect(manualTick.woke).toBe(false);
    expect(manualTick.skippedReason).toBe('scheduler_disabled');
    expect(manualTick.status.config.enabled).toBe(false);
    expect(manualTick.status.missionId).toBe(missionId);

    // Re-enable scheduling and expire cooldown (without touching lastNotifiedSignatureByMission,
    // proving cancelPendingWakeups cleared the signature when disabled): node_done wakes dispatcher!
    reqGetSpy.mockClear();
    getStatusSpy.mockClear();
    (
      daemon.scheduler as unknown as { lastWakeupByMission: Map<string, number> }
    ).lastWakeupByMission.delete(missionId);
    daemon.store.updateMissionMeta(missionId, { scheduler: { enabled: true } }, 'user:web');
    workerTerm.status = { state: 'done', msg: 'second turn' };
    await internal.handleHcEvent({
      type: 'status',
      terminal: workerTerm.address,
      data: { status: { state: 'done', msg: 'second turn' } },
    });

    expect(getStatusSpy).toHaveBeenCalledTimes(1);
    const schedulerMsgs = daemon.delivery
      .listMessages(missionId, 50)
      .filter((m) => m.fromNode === 'system:scheduler' && m.status !== 'cancelled');
    expect(schedulerMsgs.length).toBeGreaterThanOrEqual(1);
    expect(muhoHome.length).toBeGreaterThan(0);
  });
});

describe('OPT-1 (backend): buildMissionSnapshot deduplicates intra-request reads without cross-request terminal caching', () => {
  it('reads mission.yaml, _schema.yaml, nodes, and cards once per snapshot with identical output and preserves pre-upgrade card initialization & live terminal state', async () => {
    const hc = new MockHcClient({ machines: [{ name: 'local', state: 'connected' }] });
    const { daemon } = createDaemon(hc);
    const missionId = 'perf-opt1';

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: missionId, name: 'Perf OPT-1', background: 'snapshot dedup' },
        scheduler: {
          enabled: true,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 3,
          max_rework_rounds: 2,
        },
        recovery: {
          auto_resume: true,
          max_attempts: 4,
        },
        nodes: [],
      }),
    );

    await liveAgent(daemon, hc, missionId, 'dispatcher', 'dispatcher', 'idle');
    await liveAgent(daemon, hc, missionId, 'auditor', 'review', 'idle');
    const workerTerm = await liveAgent(daemon, hc, missionId, 'worker', 'normal', 'idle');

    daemon.kanban.addField(missionId, {
      name: 'area',
      type: 'enum',
      values: ['core', 'web'],
      default: 'core',
    });

    await daemon.kanban.upsertCard(missionId, {
      id: 'KB-01',
      title: 'Done prerequisite',
      status: 'done',
      priority: 'P1',
    });
    await daemon.kanban.upsertCard(missionId, {
      id: 'KB-02',
      title: 'Approved ready todo',
      status: 'todo',
      priority: 'P0',
      depends_on: ['KB-01'],
    });
    authorize(daemon, missionId, 'KB-02', 'auditor');

    await daemon.kanban.upsertCard(missionId, {
      id: 'KB-03',
      title: 'Blocked by unmet dep',
      status: 'todo',
      priority: 'P1',
      depends_on: ['KB-02'],
    });

    // Claim & deliver KB-04 on worker to exercise claim/messageStatus path
    await daemon.kanban.upsertCard(missionId, {
      id: 'KB-04',
      title: 'Claimed running card',
      status: 'todo',
      priority: 'P0',
    });
    const rev04 = authorize(daemon, missionId, 'KB-04', 'auditor');
    const claim04 = daemon.scheduler.dispatch.claim(
      { missionId, cardId: 'KB-04', revision: rev04, targetNode: 'worker' },
      'dispatcher',
    );
    daemon.scheduler.deliverClaim(missionId, 'KB-04', claim04.id);
    workerTerm.status = { state: 'working' };
    daemon.store.patchNodeRuntime(missionId, 'worker', { hcStatus: 'working' });

    // Pre-upgrade legacy card with NULL requirementJson
    await daemon.kanban.upsertCard(missionId, {
      id: 'KB-05',
      title: 'Legacy pre-upgrade card',
      status: 'backlog',
      priority: 'P2',
    });
    daemon.store.db
      .update(schema.kanbanCards)
      .set({ requirementJson: null })
      .where(and(eq(schema.kanbanCards.missionId, missionId), eq(schema.kanbanCards.id, 'KB-05')))
      .run();

    const internal = daemon as unknown as {
      buildMissionSnapshot: (
        missionId: string,
        liveTerminals?: HcTerminal[],
        options?: { liveQueried?: boolean },
      ) => Record<string, unknown> | null;
    };

    const readYamlSpy = spyOn(daemon.store, 'readMissionYaml');
    const getSchemaSpy = spyOn(daemon.kanban, 'getSchema');
    const listNodesSpy = spyOn(daemon.store, 'listNodeRows');
    const listCardsSpy = spyOn(daemon.kanban, 'listCards');
    const reqGetSpy = spyOn(daemon.kanban.requirements, 'get');

    const liveTerms = await hc.terminalList({ all: true });
    const snap1 = internal.buildMissionSnapshot(missionId, liveTerms, { liveQueried: true }) as {
      mission: { scheduler: unknown; recovery: unknown };
      schedulerStatus: unknown;
      kanban: {
        schema: unknown;
        cards: Array<{ id: string; fields: Record<string, unknown>; requirement: unknown }>;
      };
      nodes: Array<{ id: string; hc_live: boolean; agent_lost: boolean; agent_lost_reason: string | null }>;
    };

    // First snapshot: 1x mission.yaml, 1x _schema.yaml (plus 1 internal getSchema inside legacy KB-05 requirements.get->readCard),
    // 1x listNodeRows, 0x listCards, and requirements.get ONLY for legacy KB-05!
    expect(readYamlSpy).toHaveBeenCalledTimes(1);
    expect(listNodesSpy).toHaveBeenCalledTimes(1);
    expect(listCardsSpy).toHaveBeenCalledTimes(0);
    // KB-05 had NULL requirementJson -> requirements.get called twice (initial + recursive read after update)
    expect(reqGetSpy).toHaveBeenCalledTimes(2);
    expect(snap1.kanban.cards.find((c) => c.id === 'KB-05')?.requirement).toBeTruthy();

    // Second snapshot: KB-05 now has persisted requirementJson -> 0 requirements.get, 1 readMissionYaml, 1 getSchema!
    readYamlSpy.mockClear();
    getSchemaSpy.mockClear();
    listNodesSpy.mockClear();
    listCardsSpy.mockClear();
    reqGetSpy.mockClear();

    const snap2 = internal.buildMissionSnapshot(missionId, liveTerms, { liveQueried: true }) as typeof snap1;
    expect(readYamlSpy).toHaveBeenCalledTimes(1);
    expect(getSchemaSpy).toHaveBeenCalledTimes(1);
    expect(listNodesSpy).toHaveBeenCalledTimes(1);
    expect(listCardsSpy).toHaveBeenCalledTimes(0);
    expect(reqGetSpy).toHaveBeenCalledTimes(0);

    // Output equivalence check against direct non-contextual calls
    const directSchedulerStatus = daemon.scheduler.getStatus(missionId);
    const directRecovery = daemon.recovery.getRecoveryConfig(missionId);
    const directCards = daemon.kanban
      .listCards(missionId)
      .map((card) => ({ ...card, requirement: daemon.scheduler.review.describe(missionId, card) }));

    expect(snap2.schedulerStatus).toEqual(directSchedulerStatus);
    expect(snap2.mission.recovery).toEqual(directRecovery);
    expect(snap2.kanban.cards).toEqual(directCards);
    expect(snap2.kanban.cards.every((c) => c.fields.area === 'core')).toBe(true);

    // Verify NO cross-request terminalList caching: missing live terminal is reflected immediately
    const workerLive = snap2.nodes.find((n) => n.id === 'worker');
    expect(workerLive?.hc_live).toBe(true);
    expect(workerLive?.agent_lost).toBe(false);

    const snapDisconnected = internal.buildMissionSnapshot(
      missionId,
      liveTerms.filter((t) => t.address !== workerTerm.address),
      { liveQueried: true },
    ) as typeof snap1;
    const workerGone = snapDisconnected.nodes.find((n) => n.id === 'worker');
    expect(workerGone?.hc_live).toBe(false);
    expect(workerGone?.agent_lost).toBe(true);
    expect(workerGone?.agent_lost_reason).toBe('terminal_missing');
  });
});

describe('OPT-2 (backend): session refresh & mirror sync coalescing with change-triggered trailing rerun', () => {
  it('coalesces concurrent Codex session refreshes for the same binding generation and runs one trailing pass on mid-flight state change', async () => {
    const wsDir = makeTmp('muho-opt2-ws-');
    const rollout1 = join(wsDir, 'rollout-1.jsonl');
    const rollout2 = join(wsDir, 'rollout-2.jsonl');

    const hc = new MockHcClient({ machines: [{ name: 'local', state: 'connected' }] });
    await hc.fileWrite({
      path: rollout1,
      data:
        Array.from({ length: 120 }, (_, idx) =>
          JSON.stringify({
            type: 'event_msg',
            payload: { type: idx % 2 === 0 ? 'user_message' : 'agent_message', message: `r1-msg-${idx}` },
          }),
        ).join('\n') + '\n',
    });
    await hc.fileWrite({
      path: rollout2,
      data:
        [
          JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'r2-hello' } }),
          JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'r2-world' } }),
        ].join('\n') + '\n',
    });

    const { daemon } = createDaemon(hc);
    const missionId = 'perf-opt2';
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: missionId, name: 'Perf OPT-2', background: '' },
        nodes: [
          {
            id: 'codex-1',
            description: 'Codex worker',
            parent: null,
            hc: { machine: 'local', space: missionId, tag: 'codex-1' },
            workspace: { path: wsDir, isolation: 'none' },
            agent: { client: 'codex', role: 'dev', session_id: 'sess-1' },
          },
        ],
      }),
    );
    // A pinned ID without a path requires one exact lookup.
    let discoverCalls = 0;
    let fileReadCalls = 0;
    let currentDiscovered = { sessionId: 'sess-1', logPath: rollout1 };
    const gate: { release: (() => void) | null; started: (() => void) | null } = {
      release: null,
      started: null,
    };
    let useGate = true;

    const origFileRead = hc.fileRead.bind(hc);
    hc.fileRead = async (params) => {
      fileReadCalls++;
      return origFileRead(params);
    };
    hc.machineExec = async () => {
      discoverCalls++;
      if (useGate && gate.release === null) {
        gate.started?.();
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      }
      return {
        code: 0,
        signal: null,
        stdout: Buffer.from(JSON.stringify(currentDiscovered), 'utf8').toString('base64'),
        stderr: '',
        timed_out: false,
        truncated: false,
        ms: 1,
      };
    };

    const internal = daemon as unknown as {
      refreshAndSyncNodeSession: (missionId: string, nodeId: string) => Promise<void>;
    };

    // 1. 5 concurrent calls with identical binding generation -> coalesce into 1 discovery + 1 fileRead
    const releaseGate = () => {
      gate.release?.();
    };
    const firstStarted = new Promise<void>((r) => {
      gate.started = r;
    });
    const batch1 = [
      internal.refreshAndSyncNodeSession(missionId, 'codex-1'),
      internal.refreshAndSyncNodeSession(missionId, 'codex-1'),
      internal.refreshAndSyncNodeSession(missionId, 'codex-1'),
      internal.refreshAndSyncNodeSession(missionId, 'codex-1'),
      internal.refreshAndSyncNodeSession(missionId, 'codex-1'),
    ];
    await firstStarted;
    releaseGate();
    await Promise.all(batch1);

    expect(discoverCalls).toBe(1);
    expect(fileReadCalls).toBe(1);

    // 2. Verify tail=40 and tail=200 click retry return exact expected turn counts without cross-tail corruption
    const tail40 = daemon.mirror.readSessionTurns(missionId, 'codex-1', 40);
    const tail200 = daemon.mirror.readSessionTurns(missionId, 'codex-1', 200);
    expect(tail40.turns).toHaveLength(40);
    expect(tail200.turns).toHaveLength(120);
    expect(tail40.turns[39]?.text).toBe('r1-msg-119');
    expect(tail200.turns[0]?.text).toBe('r1-msg-0');

    // A stale lookup must lose even when the ID is unchanged or the path cycles back.
    for (const paths of [[rollout2], [rollout2, rollout1, rollout2]]) {
      gate.release = null;
      daemon.mirror.unbindSession(missionId, 'codex-1');
      daemon.store.patchNodeRuntime(missionId, 'codex-1', { rolloutPath: null });
      const started = new Promise<void>((resolve) => { gate.started = resolve; });
      const refresh = internal.refreshAndSyncNodeSession(missionId, 'codex-1');
      await started;
      for (const remotePath of paths) {
        daemon.mirror.bindSession({
          missionId, nodeId: 'codex-1', machine: 'local', sessionId: 'sess-1', remotePath,
        });
      }
      releaseGate();
      await refresh;
      expect(daemon.store.getNodeRow(missionId, 'codex-1')?.rolloutPath).toBe(rollout2);
      expect(daemon.mirror.readSessionTurns(missionId, 'codex-1', 2).turns.map((t) => t.text))
        .toEqual(['r2-hello', 'r2-world']);
    }

    // 3. State changes while a refresh is in flight -> multiple subsequent callers share ONE trailing rerun
    discoverCalls = 0;
    fileReadCalls = 0;
    gate.release = null;
    daemon.mirror.unbindSession(missionId, 'codex-1');
    daemon.store.patchNodeRuntime(missionId, 'codex-1', { rolloutPath: null });
    const secondStarted = new Promise<void>((r) => {
      gate.started = r;
    });
    const inFlight1 = internal.refreshAndSyncNodeSession(missionId, 'codex-1');
    await secondStarted;

    // Simulate concurrent SessionStart hook switching to sess-2 (rollout2) mid-flight
    currentDiscovered = { sessionId: 'sess-2', logPath: rollout2 };
    daemon.mirror.bindSession({
      missionId,
      nodeId: 'codex-1',
      machine: 'local',
      sessionId: 'sess-2',
      remotePath: rollout2,
    });

    // Three new callers arrive after the mid-flight binding change
    const trailingA = internal.refreshAndSyncNodeSession(missionId, 'codex-1');
    const trailingB = internal.refreshAndSyncNodeSession(missionId, 'codex-1');
    const trailingC = internal.refreshAndSyncNodeSession(missionId, 'codex-1');

    // Release pass 1 and let pass 2 run without blocking
    useGate = false;
    releaseGate();
    await Promise.all([inFlight1, trailingA, trailingB, trailingC]);

    // The trailing pass syncs the newly confirmed path without another discovery.
    expect(discoverCalls).toBe(1);
    expect(fileReadCalls).toBe(1);
    const afterSwitch = daemon.mirror.readSessionTurns(missionId, 'codex-1', 40);
    expect(afterSwitch.sessionId).toBe('sess-2');
    expect(afterSwitch.turns.map((t) => t.text)).toEqual(['r2-hello', 'r2-world']);

    // 4. A newer same-workspace log cannot replace a bound ID. A real /new can.
    const rollout3 = join(wsDir, 'rollout-3.jsonl');
    await hc.fileWrite({
      path: rollout3,
      data: JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'after-new' } }) + '\n',
    });
    currentDiscovered = { sessionId: 'sess-3', logPath: rollout3 };
    await internal.refreshAndSyncNodeSession(missionId, 'codex-1');
    expect(daemon.store.getNodeRow(missionId, 'codex-1')?.sessionId).toBe('sess-2');
    const row = daemon.store.getNodeRow(missionId, 'codex-1')!;
    await daemon.bindings.observe(row, row.sessionLaunchId, { session_id: 'sess-3', source: 'startup' });
    await internal.refreshAndSyncNodeSession(missionId, 'codex-1');
    const afterNew = daemon.mirror.readSessionTurns(missionId, 'codex-1', 40);
    expect(afterNew.sessionId).toBe('sess-3');
    expect(afterNew.turns.map((t) => t.text)).toEqual(['after-new']);
  });

  it('SessionMirrorService coalesces concurrent same-generation syncNodeSession calls and caches unchanged readSessionTurns', async () => {
    const wsDir = makeTmp('muho-mirror-opt2-');
    const logPath = join(wsDir, 'sess.jsonl');
    const hc = new MockHcClient({ machines: [{ name: 'local', state: 'connected' }] });
    await hc.fileWrite({
      path: logPath,
      data:
        JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'line-1' } }) +
        '\n',
    });

    const { daemon } = createDaemon(hc);
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-sync', name: 'Sync', background: '' },
        nodes: [
          {
            id: 'n1',
            parent: null,
            hc: { machine: 'local', space: 'm-sync', tag: 'n1' },
            workspace: { path: wsDir, isolation: 'none' },
            agent: { client: 'codex', role: 'dev' },
          },
        ],
      }),
    );

    let readCount = 0;
    let releaseRead!: () => void;
    let readStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      readStarted = r;
    });
    const gate = new Promise<void>((r) => {
      releaseRead = r;
    });
    const gatedHc = {
      async fileRead(params: { on?: string; path: string; offset?: number; limit?: number }) {
        readCount++;
        if (readCount === 1) {
          readStarted();
          await gate;
        }
        return hc.fileRead(params);
      },
    } as unknown as HcClient;

    const mirror = new SessionMirrorService({ store: daemon.store, hc: gatedHc });
    mirror.bindSession({
      missionId: 'm-sync',
      nodeId: 'n1',
      machine: 'local',
      sessionId: 'sess-coalesce',
      remotePath: logPath,
    });

    const p1 = mirror.syncNodeSession('m-sync', 'n1');
    const p2 = mirror.syncNodeSession('m-sync', 'n1');
    const p3 = mirror.syncNodeSession('m-sync', 'n1');
    await startedPromise;
    releaseRead();
    const results = await Promise.all([p1, p2, p3]);

    expect(readCount).toBe(1);
    expect(results[0]?.appendedLines).toBe(1);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);

    // readSessionTurns returns fresh data after new line is synced (cache invalidated)
    expect(mirror.readSessionTurns('m-sync', 'n1', 10).turns.map((t) => t.text)).toEqual(['line-1']);
    await hc.fileWrite({
      path: logPath,
      data:
        [
          JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'line-1' } }),
          JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'line-2' } }),
        ].join('\n') + '\n',
    });
    await mirror.syncNodeSession('m-sync', 'n1');
    expect(mirror.readSessionTurns('m-sync', 'n1', 10).turns.map((t) => t.text)).toEqual([
      'line-1',
      'line-2',
    ]);
  });
});

describe('OPT-7: git sync status probing caps concurrency, deduplicates inflight keys, and prioritizes forceFetch', () => {
  it('releases a failed fetch even when transport validation throws synchronously', async () => {
    const hc = new MockHcClient();
    const { daemon } = createDaemon(hc);
    const runtime = daemon as unknown as {
      triggerWorkspaceGitFetch(machine: string, cwd: string, manual: boolean): Promise<void>;
    };
    let calls = 0;
    hc.machineExec = () => {
      calls++;
      throw new Error('invalid machine');
    };
    await runtime.triggerWorkspaceGitFetch('remote', '/repo', true);
    await runtime.triggerWorkspaceGitFetch('remote', '/repo', true);
    expect(calls).toBe(2);
  });

  it('bounds background fetches, promotes queued manual work and releases slots after failure', async () => {
    const hc = new MockHcClient();
    const { daemon } = createDaemon(hc);
    const runtime = daemon as unknown as {
      enableBackgroundLoops: boolean;
      gitFetchInflight: Map<string, Promise<void>>;
      probeWorkspaceGitSyncStatus: (machine: string, cwd: string, options: {
        forceFetch: boolean;
        connectedMachines: Set<string>;
      }) => Promise<unknown>;
    };
    runtime.enableBackgroundLoops = true;
    const order: string[] = [];
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    hc.machineExec = async ({ argv, cwd }) => {
      active++;
      peak = Math.max(peak, active);
      try {
        if (argv?.join(' ').includes('git fetch')) {
          order.push(cwd!);
          await gate;
          if (cwd === '/0') throw new Error('offline');
        }
        const status = 'GIT=1\nROOT=/repo\nBRANCH=main\nUPSTREAM=origin/main\nAB=0\t0\n';
        return {
          code: 0, signal: null, stdout: Buffer.from(status).toString('base64'),
          stderr: '', timed_out: false, truncated: false, ms: 1,
        };
      } finally {
        active--;
      }
    };
    const poll = (i: number, forceFetch = false) => runtime.probeWorkspaceGitSyncStatus(
      'remote', '/' + i, { forceFetch, connectedMachines: new Set(['remote']) },
    );
    await Promise.all(Array.from({ length: 12 }, (_, i) => poll(i)));
    expect(order).toHaveLength(4);
    const manual = poll(11, true);
    release();
    await Promise.all([manual, ...runtime.gitFetchInflight.values()]);
    expect(order[4]).toBe('/11');
    expect(order).toHaveLength(12);
    expect(peak).toBe(4);
    expect(runtime.gitFetchInflight.size).toBe(0);
  });

  it('caps concurrent git probes to 4 across 10 independent worktrees, coalesces duplicate concurrent calls, and prioritizes manual forceFetch', async () => {
    const hc = new MockHcClient({
      machines: [
        { name: 'local', state: 'connected' },
        { name: 'remote-dev', state: 'connected' },
      ],
    });
    const { daemon } = createDaemon(hc);
    const missionId = 'perf-opt7';

    const nodes = Array.from({ length: 10 }, (_, idx) => {
      const label = String(idx + 1).padStart(2, '0');
      return {
        id: `wt-${label}`,
        description: `Worktree ${label}`,
        parent: null,
        hc: { machine: 'remote-dev', space: missionId, tag: `wt-${label}` },
        workspace: { path: `/srv/worktrees/repo-${label}`, isolation: 'none' as const },
        agent: { client: 'codex' as const, role: 'dev' },
      };
    });

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: missionId, name: 'Perf OPT-7', background: '' },
        nodes,
      }),
    );

    let activeProbes = 0;
    let peakConcurrency = 0;
    const probeCountByCwd = new Map<string, number>();
    const fetchCountByCwd = new Map<string, number>();
    const executionOrder: string[] = [];

    hc.machineExec = async (params) => {
      const cwd = params.cwd ?? '';
      const cmd = (params.argv ?? []).join(' ');
      if (cmd.includes('git fetch')) {
        fetchCountByCwd.set(cwd, (fetchCountByCwd.get(cwd) ?? 0) + 1);
        executionOrder.push(`fetch:${cwd}`);
        await Bun.sleep(10);
        return {
          code: 0,
          signal: null,
          stdout: '',
          stderr: '',
          timed_out: false,
          truncated: false,
          ms: 10,
        };
      }

      activeProbes++;
      peakConcurrency = Math.max(peakConcurrency, activeProbes);
      probeCountByCwd.set(cwd, (probeCountByCwd.get(cwd) ?? 0) + 1);
      executionOrder.push(`status:${cwd}`);
      try {
        await Bun.sleep(25);
        const match = /repo-(\d+)$/.exec(cwd);
        const num = match ? Number(match[1]) : 0;
        const out = `GIT=1\nROOT=${cwd}\nBRANCH=feat-${num}\nUPSTREAM=origin/feat-${num}\nAB=${num}\t0\n`;
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(out, 'utf8').toString('base64'),
          stderr: '',
          timed_out: false,
          truncated: false,
          ms: 25,
        };
      } finally {
        activeProbes--;
      }
    };

    const internal = daemon as unknown as {
      collectGitSyncStatus: (options: {
        missionId?: string;
        forceFetch: boolean;
      }) => Promise<{
        byNode: Record<string, { isGit: boolean; branch: string | null; ahead: number; behind: number }>;
        byMission: Record<string, { isGit: boolean; ahead: number; behind: number; nodeId: string }>;
      }>;
    };

    // Fire TWO concurrent normal polls across all 10 unique worktrees
    const [res1, res2] = await Promise.all([
      internal.collectGitSyncStatus({ missionId, forceFetch: false }),
      internal.collectGitSyncStatus({ missionId, forceFetch: false }),
    ]);

    // Concurrency strictly capped at 4 (and reached 4 across 10 workspaces)
    expect(peakConcurrency).toBeLessThanOrEqual(4);
    expect(peakConcurrency).toBe(4);

    // Every unique (machine, cwd) was probed EXACTLY ONCE across the 2 concurrent polls
    expect(probeCountByCwd.size).toBe(10);
    for (const [cwd, count] of probeCountByCwd.entries()) {
      expect(count, `expected single coalesced probe for ${cwd}`).toBe(1);
    }

    expect(Object.keys(res1.byNode)).toHaveLength(10);
    expect(res1.byMission[missionId]?.ahead).toBe(10);
    expect(res2.byMission[missionId]?.ahead).toBe(10);

    // Verify manual forceFetch: true bypasses normal cache & in-flight normal probe and preempts queued normal probes
    const mission2Id = 'perf-opt7-priority';
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: mission2Id, name: 'Priority Target', background: '' },
        nodes: [
          {
            id: 'priority-wt',
            parent: null,
            hc: { machine: 'remote-dev', space: mission2Id, tag: 'priority-wt' },
            workspace: { path: '/srv/worktrees/repo-priority', isolation: 'none' },
            agent: { client: 'codex', role: 'dev' },
          },
        ],
      }),
    );

    // Clear cache so mission1's 10 repos all queue up under normal priority
    (daemon as unknown as { gitStatusCache: Map<string, unknown> }).gitStatusCache.clear();
    executionOrder.length = 0;
    peakConcurrency = 0;

    const normalBatch = internal.collectGitSyncStatus({ missionId, forceFetch: false });
    // Let the first 4 normal probes enter slots and the remaining 6 queue in normalQueue
    await Bun.sleep(5);
    const manualForce = internal.collectGitSyncStatus({ missionId: mission2Id, forceFetch: true });

    const [normalResult, forceResult] = await Promise.all([normalBatch, manualForce]);
    expect(peakConcurrency).toBeLessThanOrEqual(4);
    expect(Object.keys(normalResult.byNode)).toHaveLength(10);
    expect(forceResult.byNode[`${mission2Id}:priority-wt`]?.isGit).toBe(true);
    expect(fetchCountByCwd.get('/srv/worktrees/repo-priority')).toBe(1);

    // Manual forceFetch jumped ahead of the tail of normalQueue (started before repo-10)
    const forceIdx = executionOrder.indexOf('fetch:/srv/worktrees/repo-priority');
    const lastNormalIdx = executionOrder.indexOf('status:/srv/worktrees/repo-10');
    expect(forceIdx).toBeGreaterThan(-1);
    expect(lastNormalIdx).toBeGreaterThan(-1);
    expect(forceIdx).toBeLessThan(lastNormalIdx);
  });
});
