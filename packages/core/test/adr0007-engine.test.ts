import { authorize, liveAgent } from './requirement-fixture.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { MuhoDaemon, RecoveryMonitorService, unwrapShellWrappedArgv } from '../src/index.ts';

const tmpDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function makeTmpDir(prefix = 'muho-adr7-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d) await d.stop().catch(() => {});
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ADR-0007 M2 engine: Scheduler, Recovery, Global Settings API & Mission Edit/Delete', () => {
  test('Mission archive survives restart, reserves the ID and preserves topology and prior status', async () => {
    const home = makeTmpDir();
    const hc = new MockHcClient();
    const start = async () => {
      const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
      daemons.push(daemon);
      const info = await daemon.start(0);
      const request = (path: string, method = 'GET', body?: unknown, token = info.token) =>
        fetch(`${info.url}/api/ui/${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
      return { daemon, request };
    };
    const { daemon, request } = await start();
    const mission = MissionFileSchema.parse({
      version: 1,
      mission: { id: 'paper', name: 'Paper' },
      recovery: { auto_resume: true, max_attempts: 2 },
      nodes: [{
        id: 'writer', parent: null, description: 'Writer',
        hc: { machine: 'local', space: 'paper', tag: 'writer', address: null },
        workspace: { path: home, isolation: 'none' },
        agent: { client: 'codex', session_id: 'keep-session', role: 'writer' },
      }],
    });
    daemon.store.createMission(mission);
    const yamlPath = daemon.store.missionYamlPath('paper');
    const yaml = readFileSync(yamlPath, 'utf8');
    daemon.subs.createInboxItem({ missionId: 'paper', title: 'Keep this question' });
    await daemon.kanban.upsertCard('paper', { id: 'KB-01', title: 'Draft', status: 'backlog' });
    const archive = 'missions/paper/archive';
    expect((await request('missions/missing/archive', 'POST')).status).toBe(404);
    expect((await request(archive, 'POST', undefined, daemon.auth.secrets.superagentToken)).status).toBe(403);
    expect((await request(archive, 'POST')).status).toBe(200);
    expect((await request(archive, 'POST')).status).toBe(200);
    expect(daemon.store.isMissionActive('paper')).toBe(false);
    expect(daemon.subs.listAllAttention()).toHaveLength(0);
    expect(daemon.recovery.triggerRecovery('paper', 'system.wake').autoResumeEnabled).toBe(false);
    expect(await (await request('missions')).json()).toEqual({ missions: [] });
    expect((await request('missions/paper', 'PATCH', { name: 'Overwrite' })).status).toBe(409);
    expect((await request('missions/paper', 'DELETE')).status).toBe(409);
    expect((await request('missions/paper/scheduler/tick', 'POST')).status).toBe(409);
    expect((await request('missions', 'POST', { mission: { ...mission, nodes: [] } })).ok).toBe(false);
    await daemon.stop();
    daemons.pop();

    const restarted = await start();
    const list = await restarted.request('archived-missions');
    expect(await list.json()).toEqual({
      missions: [{ id: 'paper', name: 'Paper', nodeCount: 1, archivedAt: expect.any(Number) }],
    });
    const restore = 'missions/paper/restore';
    expect((await restarted.request(restore, 'POST')).status).toBe(200);
    expect((await restarted.request(restore, 'POST')).status).toBe(200);
    const { store, kanban } = restarted.daemon;
    expect(store.isMissionActive('paper')).toBe(true);
    expect(restarted.daemon.subs.listAllAttention()[0]?.title).toBe('Keep this question');
    expect(store.getNodeRow('paper', 'writer')?.sessionId).toBe('keep-session');
    expect(kanban.getCard('paper', 'KB-01')?.title).toBe('Draft');
    expect(readFileSync(yamlPath, 'utf8')).toBe(yaml);
    expect(store.listEvents('paper').filter(e => e.kind === 'mission.archived')).toHaveLength(1);
    expect(store.listEvents('paper').filter(e => e.kind === 'mission.restored')).toHaveLength(1);
    expect(await (await restarted.request('archived-missions')).json()).toEqual({ missions: [] });
    store.updateMissionMeta('paper', { status: 'paused' });
    await restarted.request(archive, 'POST');
    await restarted.request(restore, 'POST');
    expect(store.getMissionRow('paper')?.status).toBe('paused');
  });

  test('Scheduler excludes dispatcher, pure terminal, and review nodes from concurrency; prevents review deadlock; handles handover & rework circuit breaker', async () => {
    const home = makeTmpDir();
    const userWorkDir = makeTmpDir('user-work-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    const missionFile = MissionFileSchema.parse({
      version: 1,
      mission: { id: 'sched-m', name: 'Sched Mission', background: 'Test auto dispatch' },
      scheduler: {
        enabled: true,
        dispatcher_node: 'dispatcher',
        max_concurrent_nodes: 1,
        max_rework_rounds: 2,
      },
      recovery: { auto_resume: true, max_attempts: 2 },
      nodes: [
        {
          id: 'dispatcher',
          description: 'Mission dispatcher',
          parent: null,
          node_role: 'dispatcher',
          lifecycle: 'normal',
          hc: { machine: 'local', space: 'sched-m', tag: 'disp', address: null },
          workspace: { path: userWorkDir, isolation: 'none' },
          agent: { client: 'codex', session_id: null, role: 'dispatcher' },
        },
        {
          id: 'exec_1',
          description: 'Active executor',
          parent: 'dispatcher',
          node_role: 'normal',
          lifecycle: 'ephemeral',
          hc: { machine: 'local', space: 'sched-m', tag: 'exec1', address: null },
          workspace: { path: userWorkDir, isolation: 'none' },
          agent: { client: 'codex', session_id: null, role: 'executor' },
        },
        {
          id: 'term_1',
          description: 'Pure terminal runner',
          parent: 'exec_1',
          hc: { machine: 'local', space: 'sched-m', tag: 'term', address: null },
          workspace: { path: userWorkDir, isolation: 'none', inherit_from: 'exec_1' },
          agent: null,
        },
        {
          id: 'rev_1',
          description: 'Independent review agent',
          parent: 'dispatcher',
          node_role: 'review',
          lifecycle: 'ephemeral',
          hc: { machine: 'local', space: 'sched-m', tag: 'rev', address: null },
          workspace: { path: userWorkDir, isolation: 'none' },
          agent: { client: 'codex', session_id: null, role: 'reviewer' },
        },
      ],
    });
    daemon.store.createMission(missionFile);

    // Mark dispatcher, term_1, and rev_1 as working — activeCount MUST still be 0!
    daemon.store.patchNodeRuntime('sched-m', 'dispatcher', {
      hcStatus: 'working',
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('sched-m', 'term_1', {
      hcStatus: 'working',
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('sched-m', 'rev_1', {
      hcStatus: 'working',
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('sched-m', 'exec_1', {
      hcStatus: 'idle',
      reconcileState: 'synced',
    });

    await liveAgent(daemon, hc, 'sched-m', 'dispatcher', 'dispatcher');
    await liveAgent(daemon, hc, 'sched-m', 'rev_1');
    const executor = await liveAgent(daemon, hc, 'sched-m', 'exec_1', 'normal', 'idle');
    const s0 = daemon.scheduler.getStatus('sched-m');
    expect(s0.activeCount).toBe(0);
    expect(s0.availableSlots).toBe(1);

    // Add backlog card (must NOT wake) and todo card KB-01 + dependent KB-02
    await daemon.kanban.upsertCard('sched-m', {
      id: 'KB-00',
      title: 'Draft idea',
      status: 'backlog',
    });
    const wakeBacklog = daemon.scheduler.evaluateAndWakeDispatcher('sched-m', 'test', {
      force: true,
    });
    expect(wakeBacklog.woke).toBe(false);
    expect(wakeBacklog.skippedReason).toBe('no_ready_todo_cards');

    await daemon.kanban.upsertCard('sched-m', {
      id: 'KB-01',
      title: 'Step 1',
      status: 'todo',
      complexity: 'medium',
      t_machine: 'local',
      t_workspace: userWorkDir,
      acceptance_type: 'review_agent',
      lifecycle: 'ephemeral',
    });
    await daemon.kanban.upsertCard('sched-m', {
      id: 'KB-02',
      title: 'Step 2 depends on Step 1',
      status: 'todo',
      complexity: 'low',
      t_machine: 'local',
      t_workspace: userWorkDir,
      depends_on: ['KB-01'],
      lifecycle: 'ephemeral',
    });

    expect(daemon.scheduler.getStatus('sched-m').readyTodoCards).toEqual([]);
    const revision = authorize(daemon, 'sched-m', 'KB-01', 'rev_1');
    authorize(daemon, 'sched-m', 'KB-02', 'rev_1');
    const wakeReady = daemon.scheduler.evaluateAndWakeDispatcher('sched-m', 'card_added', {
      force: true,
    });
    expect(wakeReady.woke).toBe(true);
    expect(wakeReady.status.readyTodoCards.map((c) => c.id)).toEqual(['KB-01']);
    expect(wakeReady.status.blockedByDepsCards.map((c) => c.id)).toEqual(['KB-02']);

    const claim = daemon.scheduler.dispatch.claim(
      { missionId: 'sched-m', cardId: 'KB-01', revision, targetNode: 'exec_1' },
      'dispatcher',
    );
    daemon.scheduler.deliverClaim('sched-m', 'KB-01', claim.id);
    await daemon.delivery.flushTarget('sched-m', 'exec_1');
    expect(hc.sentMessages.some((m) => m.text.includes('[Kanban KB-01]'))).toBe(true);
    // Now mark exec_1 as working on KB-01 (fills max_concurrent_nodes = 1)
    daemon.store.patchNodeRuntime('sched-m', 'exec_1', { hcStatus: 'working' });
    await daemon.kanban.upsertCard('sched-m', {
      id: 'KB-01',
      status: 'running',
      assignee_node: 'exec_1',
    });
    expect(daemon.scheduler.getStatus('sched-m').activeCount).toBe(1);

    // Agent delegate of normal execution node must be rejected with 429 quota_exceeded
    const dispToken = daemon.auth.issueNodeToken('sched-m', 'dispatcher');
    const fullRes = await fetch(`${info.url}/api/agent/delegate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dispToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        node_id: 'exec_2',
        machine: 'local',
        workspace: userWorkDir,
        role: 'second worker',
        node_role: 'normal',
      }),
    });
    expect(fullRes.status).toBe(429);
    const fullErr = (await fullRes.json()) as { error: { kind: string } };
    expect(fullErr.error.kind).toBe('quota_exceeded');

    // Agent delegate of independent Review Agent MUST STILL SUCCEED (no deadlock!)
    const revRes = await fetch(`${info.url}/api/agent/delegate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dispToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        node_id: 'rev_kb01',
        machine: 'local',
        workspace: userWorkDir,
        role: 'Review KB-01',
        node_role: 'review',
        lifecycle: 'ephemeral',
      }),
    });
    expect(revRes.status).toBe(201);

    // Test rework circuit breaker (max_rework_rounds = 2 -> 3rd reject escalates to Priority Inbox)
    executor.status = { state: 'idle' };
    const r1 = await daemon.scheduler.handleAcceptanceRejected({
      missionId: 'sched-m',
      cardId: 'KB-01',
      feedback: 'Missing unit test',
    });
    expect(r1.escalated).toBe(false);
    expect(r1.reworkCount).toBe(1);
    await daemon.delivery.flushTarget('sched-m', 'exec_1');
    expect(hc.sentMessages.some((m) => m.text.includes('Acceptance Rework 1 '))).toBe(true);
    executor.status = { state: 'idle' };
    const r2 = await daemon.scheduler.handleAcceptanceRejected({
      missionId: 'sched-m',
      cardId: 'KB-01',
      feedback: 'Still failing lint',
    });
    expect(r2.escalated).toBe(false);
    expect(r2.reworkCount).toBe(2);
    await daemon.delivery.flushTarget('sched-m', 'exec_1');
    expect(hc.sentMessages.some((m) => m.text.includes('Acceptance Rework 2 '))).toBe(true);
    const r3 = await daemon.scheduler.handleAcceptanceRejected({
      missionId: 'sched-m',
      cardId: 'KB-01',
      feedback: 'Third failure',
    });
    expect(r3.escalated).toBe(true);
    expect(r3.card.status).toBe('review');
    expect(
      daemon.subs.listInbox('sched-m').some((i) => i.title.includes('max_rework_rounds')),
    ).toBe(true);

    // Complete KB-01 -> must trigger dependency Handover to KB-02 rather than deleting exec_1!
    const archivedNodes: string[] = [];
    daemon.scheduler.setEphemeralArchiveHandler(async ({ nodeId }) => {
      archivedNodes.push(nodeId);
    });
    daemon.store.patchNodeRuntime('sched-m', 'exec_1', { hcStatus: 'idle' });
    const done1 = await daemon.kanban.upsertCard('sched-m', { id: 'KB-01', status: 'done' });
    const handover = await daemon.scheduler.handleCardCompleted('sched-m', done1);
    expect(handover.action).toBe('handover');
    expect(handover.downstreamCardIds).toEqual(['KB-02']);
    expect(archivedNodes).toEqual([]);

    // Now complete KB-02 on exec_1 (no remaining downstream card) -> invokes ephemeral archive hook!
    await daemon.kanban.upsertCard('sched-m', {
      id: 'KB-02',
      status: 'running',
      assignee_node: 'exec_1',
    });
    const done2 = await daemon.kanban.upsertCard('sched-m', { id: 'KB-02', status: 'done' });
    const cleanup = await daemon.scheduler.handleCardCompleted('sched-m', done2);
    expect(cleanup.action).toBe('archived');
    expect(archivedNodes).toEqual(['exec_1']);

    // Verify Global Models API + /api/agent/context embeds models
    const ctxRes = await fetch(`${info.url}/api/agent/context`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dispToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(ctxRes.status).toBe(200);
    const ctxData = (await ctxRes.json()) as { models: unknown[]; schedulerStatus: unknown };
    expect(ctxData.models.length).toBeGreaterThanOrEqual(3);
    expect(ctxData.schedulerStatus).toBeDefined();

    // Verify Global Settings endpoints
    const modelsPost = await fetch(`${info.url}/api/ui/models`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        id: 'claude-deep',
        client: 'claude',
        model_name: 'claude-opus-4-6',
        effort: 'high',
        description: '深度架构与论文写作',
      }),
    });
    expect(modelsPost.status).toBe(201);
    const harnessRes = await fetch(`${info.url}/api/ui/harnesses`, { headers: authHeaders });
    expect(harnessRes.status).toBe(200);
  });

  test('RecoveryMonitorService works independently of scheduler (manual Mission direct resume + scheduled Mission dispatcher resume + max_attempts escalation)', async () => {
    const home = makeTmpDir();
    const userWorkDir = makeTmpDir('manual-work-');
    writeFileSync(join(userWorkDir, 'keep-me.txt'), 'precious user file');

    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Pure manual Mission: scheduler.enabled = false, recovery.auto_resume = true
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'manual-m', name: 'Manual Mission', background: 'Paper writing' },
        scheduler: {
          enabled: false,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 3,
          max_rework_rounds: 2,
        },
        recovery: { auto_resume: true, max_attempts: 2 },
        nodes: [
          {
            id: 'writer',
            description: 'Manual writer',
            parent: null,
            hc: { machine: 'local', space: 'manual-m', tag: 'w', address: null },
            workspace: { path: userWorkDir, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'writer' },
          },
        ],
      }),
    );

    // Simulate transient network error (hc_status stays native 'error')
    expect(RecoveryMonitorService.isTransientNetworkError('ECONNRESET: stream disconnected')).toBe(
      true,
    );
    expect(RecoveryMonitorService.isTransientNetworkError('SyntaxError: unexpected token')).toBe(
      false,
    );

    const obs = daemon.recovery.observeNodeTransition({
      missionId: 'manual-m',
      nodeId: 'writer',
      previousStatus: 'working',
      status: { state: 'error', msg: 'API stream disconnected (ECONNRESET)' },
    });
    expect(obs.tagged).toBe(true);
    expect(daemon.store.getNodeRow('manual-m', 'writer')?.interruptReason).toBe('network_or_sleep');

    // Trigger recovery #1 -> routed directly (no dispatcher!)
    const t1 = daemon.recovery.triggerRecovery('manual-m', 'network.restored');
    expect(t1.routedVia).toBe('direct');
    expect(t1.resumedNodes).toEqual(['writer']);
    const msgs = daemon.delivery.listMessages('manual-m');
    expect(msgs.some((m) => m.fromNode === 'system:recovery' && m.toNode === 'writer')).toBe(true);

    // Trigger recovery #2 -> still within max_attempts=2
    const t2 = daemon.recovery.triggerRecovery('manual-m', 'system.wake');
    expect(t2.resumedNodes).toEqual(['writer']);

    // Trigger recovery #3 -> exceeds max_attempts=2 -> escalates to Priority Inbox
    const t3 = daemon.recovery.triggerRecovery('manual-m', 'network.restored');
    expect(t3.escalatedNodes).toEqual(['writer']);
    expect(
      daemon.subs.listInbox('manual-m').some((i) => i.title.includes('auto-resume limit')),
    ).toBe(true);

    // Test Mission Edit API (updates mission.yaml & SQLite)
    const editRes = await fetch(`${info.url}/api/ui/missions/manual-m`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Renamed Manual Mission',
        background: 'Updated paper scope',
        recovery: { auto_resume: false, max_attempts: 4 },
      }),
    });
    expect(editRes.status).toBe(200);
    const updatedYaml = readFileSync(daemon.store.missionYamlPath('manual-m'), 'utf8');
    expect(updatedYaml).toContain('Renamed Manual Mission');
    expect(updatedYaml).toContain('auto_resume: false');

    // Test Mission Safe Delete API: moves control dir to .trash AND NEVER touches userWorkDir!
    const delRes = await fetch(`${info.url}/api/ui/missions/manual-m`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    const delData = (await delRes.json()) as { deleted: string; trashPath: string };
    expect(delData.deleted).toBe('manual-m');
    expect(existsSync(delData.trashPath)).toBe(true);
    expect(existsSync(join(userWorkDir, 'keep-me.txt'))).toBe(true);
  });

  test('QA Gate 1 regressions: error-terminal recovery delivery, concurrent delegate lock, keep_terminals label strip, array acceptance_criteria & status enum validation', async () => {
    const home = makeTmpDir();
    const userWorkDir = makeTmpDir('qa-work-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'qa-m', name: 'QA Mission', background: '' },
        scheduler: {
          enabled: true,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 1,
          max_rework_rounds: 2,
        },
        recovery: { auto_resume: true, max_attempts: 2 },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            hc: { machine: 'local', space: 'qa-m', tag: 'disp', address: null },
            workspace: { path: userWorkDir, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dispatcher' },
          },
        ],
      }),
    );

    await liveAgent(daemon, hc, 'qa-m', 'dispatcher', 'dispatcher');
    await liveAgent(daemon, hc, 'qa-m', 'auditor');
    await daemon.kanban.upsertCard('qa-m', {
      id: 'KB-RACE',
      title: 'Test serialization',
      status: 'todo',
    });
    const revision = authorize(daemon, 'qa-m', 'KB-RACE');
    // 1) Concurrent /api/agent/delegate race: with max_concurrent_nodes=1, only ONE can succeed (201), the other MUST get 429!
    const dispToken = daemon.auth.issueNodeToken('qa-m', 'dispatcher');
    const [rA, rB] = await Promise.all([
      fetch(`${info.url}/api/agent/delegate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${dispToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: 'race_a',
          card_id: 'KB-RACE',
          revision,
          machine: 'local',
          workspace: userWorkDir,
          role: 'worker a',
        }),
      }),
      fetch(`${info.url}/api/agent/delegate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${dispToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: 'race_b',
          card_id: 'KB-RACE',
          revision,
          machine: 'local',
          workspace: userWorkDir,
          role: 'worker b',
        }),
      }),
    ]);
    const statuses = [rA.status, rB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 429]);

    // Spoofing node_role="dispatcher" must be rejected with 403
    const spoofRes = await fetch(`${info.url}/api/agent/delegate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dispToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_id: 'evil_disp',
        machine: 'local',
        workspace: userWorkDir,
        role: 'spoof',
        node_role: 'dispatcher',
      }),
    });
    expect(spoofRes.status).toBe(403);

    // 2) Direct recovery delivery to terminal in hc_status === 'error' MUST deliver (not defer!)
    const winnerId = rA.status === 201 ? 'race_a' : 'race_b';
    const winnerAddr = daemon.store.getNodeRow('qa-m', winnerId)?.hcAddress as string;
    const winnerTerm = await hc.terminalGet(winnerAddr);
    winnerTerm.status = { state: 'error', msg: 'ECONNRESET: stream disconnected' };
    // Disable scheduler to test direct system:recovery path
    await fetch(`${info.url}/api/ui/missions/qa-m`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ scheduler: { enabled: false } }),
    });
    daemon.recovery.observeNodeTransition({
      missionId: 'qa-m',
      nodeId: winnerId,
      previousStatus: 'working',
      status: { state: 'error', msg: 'ECONNRESET: stream disconnected' },
    });
    expect(daemon.recovery.triggerRecovery('qa-m', 'network.restored').resumedNodes).toEqual([]);
    const manualId = 'manual_exec';
    const manual = await liveAgent(daemon, hc, 'qa-m', manualId, 'normal');
    manual.status = { state: 'error', msg: 'ECONNRESET: stream disconnected' };
    daemon.recovery.observeNodeTransition({
      missionId: 'qa-m',
      nodeId: manualId,
      previousStatus: 'working',
      status: manual.status,
    });
    const recRes = daemon.recovery.triggerRecovery('qa-m', 'network.restored');
    expect(recRes.routedVia).toBe('direct');
    await daemon.delivery.flushTarget('qa-m', manualId);
    expect(
      hc.sentMessages.some(
        (m) => m.terminal === manual.address && m.text.includes('from="system:recovery"'),
      ),
    ).toBe(true);
    const recoveryMsgs = daemon.delivery
      .listMessages('qa-m')
      .filter((m) => m.fromNode === 'system:recovery' && m.toNode === manualId);
    expect(recoveryMsgs.length).toBeGreaterThanOrEqual(1);
    expect(recoveryMsgs[0].status).toBe('delivered');

    // 3) Invalid mission status enum rejected with 400
    const badStatus = await fetch(`${info.url}/api/ui/missions/qa-m`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: 'totally_invalid' }),
    });
    expect(badStatus.status).toBe(400);

    // 4) acceptance_criteria accepts string[]
    const arrCardRes = await fetch(`${info.url}/api/ui/missions/qa-m/kanban/cards`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        id: 'KB-99',
        title: 'Array criteria',
        status: 'todo',
        acceptance_criteria: ['bun test passes', 'no lint errors'],
      }),
    });
    expect(arrCardRes.status).toBe(200);
    const arrCard = (await arrCardRes.json()) as { card: { acceptance_criteria: string } };
    expect(arrCard.card.acceptance_criteria).toBe('bun test passes\nno lint errors');

    // 5) DELETE with kill_terminals=false strips Muho managed labels from surviving hc terminals
    const delKeepRes = await fetch(`${info.url}/api/ui/missions/qa-m?kill_terminals=false`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delKeepRes.status).toBe(200);
    const survivingTerm = await hc.terminalGet(winnerAddr);
    expect(survivingTerm.state).toBe('live');
    expect(survivingTerm.labels['muho.managed']).toBeUndefined();
    expect(survivingTerm.labels['muho.mission']).toBeUndefined();
    expect(survivingTerm.labels['muho.node']).toBeUndefined();
  });

  test('Enabling scheduler automatically creates and spawns the resident dispatcher_node with Mission space', async () => {
    const home = makeTmpDir('muho-autodisp-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Create a brand-new Mission with 0 nodes and scheduler disabled
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'spaceup-dev', name: 'SpaceUp Dev', background: 'Auto dispatcher test' },
        nodes: [],
      }),
    );

    // Enable scheduler via PATCH /api/ui/missions/:id with explicit dispatcher_client
    const patchRes = await fetch(`${info.url}/api/ui/missions/spaceup-dev`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        scheduler: {
          enabled: true,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 3,
          max_rework_rounds: 2,
        },
        dispatcher_client: 'agy',
      }),
    });
    expect(patchRes.status).toBe(200);
    const snap = (await patchRes.json()) as {
      nodes: Array<{
        id: string;
        parent: string | null;
        node_role: string;
        hc: { machine: string; space: string; address: string | null };
        agent: { client: string } | null;
      }>;
      schedulerStatus: { dispatcherExists: boolean; activeCount: number };
    };

    expect(snap.schedulerStatus.dispatcherExists).toBe(true);
    expect(snap.schedulerStatus.activeCount).toBe(0);
    const dispNode = snap.nodes.find((n) => n.id === 'dispatcher');
    expect(dispNode).toBeDefined();
    expect(dispNode?.parent).toBeNull();
    expect(dispNode?.node_role).toBe('dispatcher');
    expect(dispNode?.hc.machine).toBe('local');
    expect(dispNode?.hc.space).toBe('spaceup-dev');
    expect(dispNode?.hc.address).toBeTruthy();
    expect(dispNode?.agent?.client).toBe('agy');

    // Verify live hc terminal was spawned with agy --dangerously-skip-permissions
    const terms = await hc.terminalList({ all: true, labels: { 'muho.mission': 'spaceup-dev' } });
    expect(terms).toHaveLength(1);
    expect(unwrapShellWrappedArgv(terms[0].argv)[0]).toBe('agy');
    expect(terms[0].argv).toContain('--dangerously-skip-permissions');

    // Re-saving PATCH with scheduler still enabled is idempotent (no duplicate node or extra terminal)
    const patchAgain = await fetch(`${info.url}/api/ui/missions/spaceup-dev`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ scheduler: { enabled: true, max_concurrent_nodes: 4 } }),
    });
    expect(patchAgain.status).toBe(200);
    const termsAfter = await hc.terminalList({
      all: true,
      labels: { 'muho.mission': 'spaceup-dev' },
    });
    expect(termsAfter).toHaveLength(1);
  });

  test('Global dispatcher defaults apply on auto-create, and cross-Harness node switch clears stale session_id and restarts cleanly', async () => {
    const home = makeTmpDir('muho-disp-defaults-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // 1) Save global dispatcher defaults (claude / claude-sonnet-4-6 / high)
    const putDefaults = await fetch(`${info.url}/api/ui/dispatch/defaults`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        client: 'claude',
        model: 'claude-sonnet-4-6',
        effort: 'high',
      }),
    });
    expect(putDefaults.status).toBe(200);
    const defBody = (await putDefaults.json()) as {
      defaults: { client: string; model?: string; effort?: string };
    };
    expect(defBody.defaults).toEqual({
      client: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'high',
    });

    // 2) Create Mission and enable scheduler without explicit overrides -> inherits global defaults!
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'disp-switch', name: 'Switch Test', background: 'Test defaults & switch' },
        nodes: [],
      }),
    );
    const enableRes = await fetch(`${info.url}/api/ui/missions/disp-switch`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ scheduler: { enabled: true } }),
    });
    expect(enableRes.status).toBe(200);
    const terms1 = await hc.terminalList({ all: true, labels: { 'muho.mission': 'disp-switch' } });
    expect(terms1).toHaveLength(1);
    const oldAddr = terms1[0].address;
    expect(unwrapShellWrappedArgv(terms1[0].argv)[0]).toBe('claude');
    expect(terms1[0].argv).toContain('--model');
    expect(terms1[0].argv).toContain('claude-sonnet-4-6');
    expect(terms1[0].argv).toContain('--effort');
    expect(terms1[0].argv).toContain('high');
    expect(terms1[0].argv).toContain('--dangerously-skip-permissions');

    // Bind a Claude session_id and stale harnessVersion to simulate active session
    daemon.store.patchNodeRuntime('disp-switch', 'dispatcher', {
      sessionId: 'claude-sess-old-999',
      rolloutPath: '/tmp/claude-old.jsonl',
      harnessVersion: '2.1.99-old-claude',
    });

    // 3) Switch dispatcher from claude -> agy with restart: true
    const switchRes = await fetch(`${info.url}/api/ui/missions/disp-switch/nodes/dispatcher`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        agent: {
          client: 'agy',
          config: { model: 'gemini-4-neon', effort: 'medium' },
        },
        restart: true,
      }),
    });
    expect(switchRes.status).toBe(200);
    const switchJson = (await switchRes.json()) as {
      restarted: boolean;
      clientChanged: boolean;
      node: {
        client: string;
        sessionId: string | null;
        rolloutPath: string | null;
        harnessVersion: string | null;
        hcAddress: string;
      };
    };
    expect(switchJson.restarted).toBe(true);
    expect(switchJson.clientChanged).toBe(true);
    expect(switchJson.node.client).toBe('agy');
    // Stale Claude session_id, rolloutPath & harnessVersion MUST be cleared so AGY never inherits Claude state
    expect(switchJson.node.sessionId).toBeNull();
    expect(switchJson.node.rolloutPath).toBeNull();
    expect(switchJson.node.harnessVersion).not.toBe('2.1.99-old-claude');
    expect(switchJson.node.hcAddress).not.toBe(oldAddr);

    // Old Claude PTY was cleanly killed and replaced by a single live AGY PTY
    const oldTerm = await hc.terminalGet(oldAddr);
    expect(oldTerm.state).toBe('finished');
    const newTerm = await hc.terminalGet(switchJson.node.hcAddress);
    expect(newTerm.state).toBe('live');
    expect(unwrapShellWrappedArgv(newTerm.argv)[0]).toBe('agy');
    expect(newTerm.argv).toContain('--model');
    expect(newTerm.argv).toContain('gemini-4-neon');
    expect(newTerm.argv).toContain('--effort');
    expect(newTerm.argv).toContain('medium');
    expect(newTerm.argv).toContain('--dangerously-skip-permissions');
    expect(newTerm.argv).not.toContain('--conversation');
    expect(newTerm.argv).not.toContain('claude-sess-old-999');
  });

  test('edge-triggered error observation and open inbox deduplication prevent duplicate recovery/inbox spam', async () => {
    const home = makeTmpDir('muho-dedupe-');
    const workDir = makeTmpDir('muho-dedupe-work-');

    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'dedupe-m', name: 'Dedupe Test', background: 'Test error dedupe' },
        recovery: { auto_resume: true, max_attempts: 3 },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            hc: { machine: 'local', space: 'dedupe-m', tag: 'dispatcher', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 'codex-sess-123', role: 'dispatcher' },
          },
        ],
      }),
    );

    // 1) Repeated error events while staying in error -> only 1 node.interrupted & 1 open inbox item
    const obs1 = daemon.recovery.observeNodeTransition({
      missionId: 'dedupe-m',
      nodeId: 'dispatcher',
      previousStatus: 'working',
      status: { state: 'error', msg: 'unexpected status 502 Bad Gateway' },
    });
    const obs2 = daemon.recovery.observeNodeTransition({
      missionId: 'dedupe-m',
      nodeId: 'dispatcher',
      previousStatus: 'error',
      status: { state: 'error', msg: 'unexpected status 502 Bad Gateway' },
    });
    expect(obs1.tagged).toBe(true);
    expect(obs2.tagged).toBe(false);

    const sub1 = await daemon.subs.handleNodeTransition({
      missionId: 'dedupe-m',
      nodeId: 'dispatcher',
      state: 'live',
      status: { state: 'error', msg: 'unexpected status 502 Bad Gateway' },
      previousStatus: 'working',
      previousState: 'live',
      previousTurn: 0,
      currentTurn: 0,
    });
    const sub2 = await daemon.subs.handleNodeTransition({
      missionId: 'dedupe-m',
      nodeId: 'dispatcher',
      state: 'live',
      status: { state: 'error', msg: 'unexpected status 502 Bad Gateway' },
      previousStatus: 'error',
      previousState: 'live',
      previousTurn: 0,
      currentTurn: 0,
    });
    // Even if status flickers working -> error again while previous open error inbox is unresolved, dedupe open inbox!
    const sub3 = await daemon.subs.handleNodeTransition({
      missionId: 'dedupe-m',
      nodeId: 'dispatcher',
      state: 'live',
      status: { state: 'error', msg: 'unexpected status 502 Bad Gateway (retry)' },
      previousStatus: 'working',
      previousState: 'live',
      previousTurn: 0,
      currentTurn: 0,
    });
    expect(sub1.createdInboxIds).toHaveLength(1);
    expect(sub2.createdInboxIds).toHaveLength(0);
    expect(sub3.createdInboxIds).toHaveLength(0);
    expect(daemon.subs.listInbox('dedupe-m')).toHaveLength(1);
    const interruptedEvents = daemon.store
      .listEvents('dedupe-m')
      .filter((e) => e.kind === 'node.interrupted');
    expect(interruptedEvents).toHaveLength(1);

    // 2) Live restart via /resume endpoint preserves session_id when fresh=false and clears when fresh=true
    const resResume = await fetch(`${info.url}/api/ui/missions/dedupe-m/nodes/dispatcher/resume`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ fresh: false }),
    });
    expect(resResume.status).toBe(200);
    const resumeJson = (await resResume.json()) as {
      ok: boolean;
      address: string;
      session_id: string | null;
      action: string;
    };
    expect(resumeJson.ok).toBe(true);
    expect(resumeJson.action).toBe('resume');
    expect(resumeJson.session_id).toBe('codex-sess-123');
    const resumedTerm = await hc.terminalGet(resumeJson.address);
    expect(resumedTerm.argv).toContain('resume');
    expect(resumedTerm.argv).toContain('codex-sess-123');

    const resFresh = await fetch(`${info.url}/api/ui/missions/dedupe-m/nodes/dispatcher/resume`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ fresh: true }),
    });
    expect(resFresh.status).toBe(200);
    const freshJson = (await resFresh.json()) as {
      ok: boolean;
      address: string;
      session_id: string | null;
      action: string;
    };
    expect(freshJson.action).toBe('spawn');
    expect(freshJson.session_id).toBeNull();
    // Previous live PTY was terminated
    expect((await hc.terminalGet(resumeJson.address)).state).toBe('finished');
    expect((await hc.terminalGet(freshJson.address)).state).toBe('live');
  });

  test('prevents scheduler self-wakeup, duplicate token-burning loops, stale queued wakeups, and provisions local bin/muho', async () => {
    const home = makeTmpDir('muho-sched-guard-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // 1) Local `$MUHO_HOME/bin/muho` shim is provisioned automatically on daemon startup
    expect(existsSync(join(home, 'bin', 'muho'))).toBe(true);

    // 2) Create Mission with scheduler enabled and a working dispatcher
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'loop-guard', name: 'Loop Guard', background: 'Prevent runaway wakeups' },
        scheduler: { enabled: true, dispatcher_node: 'dispatcher', max_concurrent_nodes: 4 },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            hc: { machine: 'local', space: 'loop-guard', tag: 'dispatcher' },
            workspace: { path: home, isolation: 'none' },
            agent: { client: 'codex', role: 'Dispatcher' },
          },
        ],
      }),
    );
    const dispTerm = await hc.terminalRun({
      cwd: home,
      labels: { 'muho.managed': '1', 'muho.mission': 'loop-guard', 'muho.node': 'dispatcher' },
    });
    dispTerm.status = { state: 'working' };
    daemon.store.patchNodeRuntime('loop-guard', 'dispatcher', {
      address: dispTerm.address,
      hcStatus: 'working',
      reconcileState: 'synced',
    });

    await liveAgent(daemon, hc, 'loop-guard', 'auditor');
    // 3) Dispatcher creating its own todo card must NOT self-wake
    const dispToken = daemon.auth.issueNodeToken('loop-guard', 'dispatcher');
    const selfUpsert = await fetch(`${info.url}/api/agent/kanban/upsert`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dispToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'KB-SELF', title: 'Created by dispatcher', status: 'todo' }),
    });
    expect(selfUpsert.status).toBe(200);
    expect(hc.sentMessages.length).toBe(0);

    // 4) External user creating a todo card queues a single wakeup while dispatcher is working
    const userUpsert = await fetch(`${info.url}/api/ui/missions/loop-guard/kanban/cards`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: 'KB-USER', title: 'User task', status: 'todo' }),
    });
    expect(userUpsert.status).toBe(200);

    expect(daemon.scheduler.evaluateAndWakeDispatcher('loop-guard', 'unapproved').woke).toBe(false);
    authorize(daemon, 'loop-guard', 'KB-USER');
    expect(daemon.scheduler.evaluateAndWakeDispatcher('loop-guard', 'approved').woke).toBe(true);
    // Repeated evaluation for the exact same unchanged ready-card set is deduplicated (no loop!)
    const dupWake = daemon.scheduler.evaluateAndWakeDispatcher('loop-guard', 'kanban_disk_sync');
    expect(dupWake.woke).toBe(false);
    expect(dupWake.skippedReason).toBe('already_notified');

    // Dispatcher transitioning to idle must NOT self-wake
    const selfIdleWake = daemon.scheduler.evaluateAndWakeDispatcher('loop-guard', 'node_idle', {
      actorNode: 'dispatcher',
    });
    expect(selfIdleWake.woke).toBe(false);
    expect(selfIdleWake.skippedReason).toBe('self_actor');

    // 5) Before dispatcher finishes, cards are moved out of todo (or scheduler paused) ->
    // when user later interrupts dispatcher to idle, stale queued wakeup is CANCELLED and NOT delivered!
    await fetch(`${info.url}/api/ui/missions/loop-guard/kanban/cards/KB-SELF`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: 'backlog' }),
    });
    await fetch(`${info.url}/api/ui/missions/loop-guard/kanban/cards/KB-USER`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: 'backlog' }),
    });
    dispTerm.status = { state: 'idle' };
    const flushRes = await daemon.delivery.flushTarget('loop-guard', 'dispatcher');
    expect(flushRes.delivered).toBe(0);
    expect(hc.sentMessages.length).toBe(0);

    // 6) Pausing scheduler via PATCH cancels any queued wakeup even when todo cards remain
    dispTerm.status = { state: 'working' };
    await fetch(`${info.url}/api/ui/missions/loop-guard/kanban/cards`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: 'KB-PAUSE', title: 'Should pause cleanly', status: 'todo' }),
    });
    authorize(daemon, 'loop-guard', 'KB-PAUSE');
    expect(
      daemon.scheduler.evaluateAndWakeDispatcher('loop-guard', 'approved', { force: true }).woke,
    ).toBe(true);
    await fetch(`${info.url}/api/ui/missions/loop-guard`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ scheduler: { enabled: false } }),
    });
    dispTerm.status = { state: 'idle' };
    const flushAfterPause = await daemon.delivery.flushTarget('loop-guard', 'dispatcher');
    expect(flushAfterPause.delivered).toBe(0);
    expect(hc.sentMessages.length).toBe(0);

    // 7) notify_nodes skips fresh empty sessions (lastTurn === 0, idle) and notifies only active/conversational nodes
    daemon.store.addNodeToMission('loop-guard', {
      id: 'active_worker',
      description: 'Already conversed',
      parent: 'dispatcher',
      node_role: 'normal',
      lifecycle: 'normal',
      ownership: 'managed',
      hc: { machine: 'local', space: 'loop-guard', tag: 'active_worker', address: null },
      workspace: { path: home, isolation: 'none' },
      agent: { client: 'codex', session_id: null, role: 'Worker' },
    });
    const activeTerm = await hc.terminalRun({
      cwd: home,
      labels: { 'muho.managed': '1', 'muho.mission': 'loop-guard', 'muho.node': 'active_worker' },
    });
    daemon.store.patchNodeRuntime('loop-guard', 'dispatcher', {
      hcStatus: 'idle',
      lastTurn: 0,
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('loop-guard', 'active_worker', {
      address: activeTerm.address,
      hcStatus: 'idle',
      lastTurn: 2,
      reconcileState: 'synced',
    });

    await fetch(`${info.url}/api/ui/missions/loop-guard`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        knowledge: [{ name: 'Repo', location: '/tmp/repo' }],
        notify_nodes: true,
      }),
    });
    await daemon.delivery.flushTarget('loop-guard', 'dispatcher');
    await daemon.delivery.flushTarget('loop-guard', 'active_worker');
    // Fresh idle dispatcher (turn=0) gets 0 messages; active_worker (turn=2) gets the context refresh notice
    expect(hc.sentMessages.filter((m) => m.terminal === dispTerm.address)).toHaveLength(0);
    expect(hc.sentMessages.filter((m) => m.terminal === activeTerm.address)).toHaveLength(1);
  });
});
