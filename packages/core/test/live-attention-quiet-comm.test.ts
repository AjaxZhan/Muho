import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { runCli } from '../../cli/src/runner.ts';
import { mergeGatedCodexHooks } from '../src/harnesses/codex-assets.ts';
import { mergeGatedClaudeHooks, mergeGatedKimiHooks } from '../src/harnesses/harness-assets.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';

describe('ADR-0011 M1: Quiet communication, debounced Live Attention auto-heal, and message cancellation', () => {
  const tmpDirs: string[] = [];
  const daemons: MuhoDaemon[] = [];

  function makeTmpDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (daemons.length > 0) {
      const d = daemons.pop();
      await d?.stop();
    }
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Transient blocked state (< debounce window) produces 0 inbox items, 0 notifications, and 0 watchdog messages', async () => {
    const home = makeTmpDir('muho-m1-debounce-');
    const ws = makeTmpDir('muho-m1-ws-');
    const hc = new MockHcClient();
    const sentNotifications: Array<{ subtitle: string; title: string }> = [];

    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      blockedDebounceMs: 60,
      notificationSender: async (payload) => {
        sentNotifications.push({ subtitle: payload.subtitle, title: payload.title });
      },
    });
    daemons.push(daemon);
    await daemon.start(0);

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-flicker', name: 'Flicker Test', background: '' },
        nodes: [
          {
            id: 'root_dev',
            description: 'Root developer',
            parent: null,
            hc: { machine: 'local', space: 'm-flicker', tag: 'dev', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    // Node briefly enters `blocked`...
    daemon.store.patchNodeRuntime('m-flicker', 'root_dev', {
      hcStatus: 'blocked',
      reconcileState: 'synced',
    });
    const r1 = await daemon.subs.handleNodeTransition({
      missionId: 'm-flicker',
      nodeId: 'root_dev',
      state: 'live',
      status: { state: 'blocked', kind: 'permission', msg: 'Transient prompt' },
      previousStatus: 'working',
      previousState: 'live',
      previousTurn: 1,
      currentTurn: 1,
    });
    expect(r1.debounced).toBe(true);
    expect(r1.createdInboxIds).toHaveLength(0);

    // ...and recovers to `working` after 15ms (well within 60ms debounce)
    await Bun.sleep(15);
    daemon.store.patchNodeRuntime('m-flicker', 'root_dev', { hcStatus: 'working' });
    await daemon.subs.handleNodeTransition({
      missionId: 'm-flicker',
      nodeId: 'root_dev',
      state: 'live',
      status: { state: 'working' },
      previousStatus: 'blocked',
      previousState: 'live',
      previousTurn: 1,
      currentTurn: 1,
    });

    // Wait past the original 60ms window and verify nothing was created
    await Bun.sleep(70);
    expect(daemon.subs.listInbox('m-flicker', { includeResolved: true })).toHaveLength(0);
    expect(sentNotifications).toHaveLength(0);
  });

  test('Sustained blocked state creates Live Attention card and auto-resolves silently (+ retracts queued watchdog) when node recovers, without touching ask-human', async () => {
    const home = makeTmpDir('muho-m1-autoheal-');
    const ws = makeTmpDir('muho-m1-ws2-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      blockedDebounceMs: 35,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    const tRoot = await hc.terminalRun({ cwd: ws });
    tRoot.status = { state: 'blocked' };
    const tParent = await hc.terminalRun({ cwd: ws });
    tParent.status = { state: 'working' }; // busy parent so watchdog message queues!
    const tChild = await hc.terminalRun({ cwd: ws });
    tChild.status = { state: 'blocked' };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-heal', name: 'Auto Heal Mission', background: '' },
        nodes: [
          {
            id: 'solo_root',
            description: 'Solo root',
            parent: null,
            hc: { machine: 'local', space: 'm-heal', tag: 'solo', address: tRoot.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'solo' },
          },
          {
            id: 'lead',
            description: 'Busy lead',
            parent: null,
            hc: { machine: 'local', space: 'm-heal', tag: 'lead', address: tParent.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'lead' },
          },
          {
            id: 'worker',
            description: 'Child worker',
            parent: 'lead',
            hc: { machine: 'local', space: 'm-heal', tag: 'worker', address: tChild.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'worker' },
          },
        ],
      }),
    );

    daemon.store.patchNodeRuntime('m-heal', 'solo_root', {
      address: tRoot.address,
      hcStatus: 'blocked',
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('m-heal', 'lead', {
      address: tParent.address,
      hcStatus: 'working',
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('m-heal', 'worker', {
      address: tChild.address,
      hcStatus: 'blocked',
      reconcileState: 'synced',
    });

    // Explicit ask-human item on solo_root must NEVER auto-resolve on status transitions
    const askHuman = daemon.subs.createInboxItem({
      missionId: 'm-heal',
      nodeId: 'solo_root',
      kind: 'need_human',
      title: 'Choose caching strategy',
      question: 'LRU or TTL?',
    });

    // Both solo_root and worker stay blocked beyond 35ms debounce
    await daemon.subs.handleNodeTransition({
      missionId: 'm-heal',
      nodeId: 'solo_root',
      state: 'live',
      status: { state: 'blocked', kind: 'permission', msg: 'Allow rm?' },
      previousStatus: 'working',
      previousState: 'live',
      previousTurn: 1,
      currentTurn: 1,
    });
    await daemon.subs.handleNodeTransition({
      missionId: 'm-heal',
      nodeId: 'worker',
      state: 'live',
      status: { state: 'blocked', kind: 'permission', msg: 'Allow curl?' },
      previousStatus: 'working',
      previousState: 'live',
      previousTurn: 1,
      currentTurn: 1,
    });

    await Bun.sleep(60);

    // Verify open blocked_dialog exists for solo_root AND queued watchdog exists for busy lead
    const openBefore = daemon.subs.listInbox('m-heal');
    expect(openBefore.map((i) => i.kind).sort()).toEqual(['blocked_dialog', 'need_human']);
    const leadMsgsBefore = daemon.delivery
      .listMessages('m-heal', 20)
      .filter((m) => m.toNode === 'lead');
    expect(leadMsgsBefore).toHaveLength(1);
    expect(leadMsgsBefore[0]?.status).toBe('queued');

    // Cross-mission GET /api/ui/attention returns both open items with missionName
    const attRes = await fetch(`${info.url}/api/ui/attention`, { headers: authHeaders });
    expect(attRes.status).toBe(200);
    const attJson = (await attRes.json()) as {
      items: Array<{ id: string; kind: string; missionName: string }>;
    };
    expect(attJson.items).toHaveLength(2);
    expect(attJson.items[0]?.missionName).toBe('Auto Heal Mission');

    // Now user unblocks both terminals directly -> both transition back to `working`
    tRoot.status = { state: 'working' };
    tChild.status = { state: 'working' };
    daemon.store.patchNodeRuntime('m-heal', 'solo_root', { hcStatus: 'working' });
    daemon.store.patchNodeRuntime('m-heal', 'worker', { hcStatus: 'working' });

    const healRoot = await daemon.subs.handleNodeTransition({
      missionId: 'm-heal',
      nodeId: 'solo_root',
      state: 'live',
      status: { state: 'working' },
      previousStatus: 'blocked',
      previousState: 'live',
      previousTurn: 1,
      currentTurn: 1,
    });
    expect(healRoot.autoResolvedIds).toHaveLength(1);

    await daemon.subs.handleNodeTransition({
      missionId: 'm-heal',
      nodeId: 'worker',
      state: 'live',
      status: { state: 'working' },
      previousStatus: 'blocked',
      previousState: 'live',
      previousTurn: 1,
      currentTurn: 1,
    });

    // blocked_dialog is silently auto-resolved (0 messages sent to solo_root!), while need_human remains open!
    const openAfter = daemon.subs.listInbox('m-heal');
    expect(openAfter.map((i) => i.id)).toEqual([askHuman.id]);
    const allAfter = daemon.subs.listInbox('m-heal', { includeResolved: true });
    const resolvedBlocked = allAfter.find((i) => i.kind === 'blocked_dialog');
    expect(resolvedBlocked?.status).toBe('resolved');
    expect(resolvedBlocked?.autoResolved).toBe(true);
    expect(hc.sentMessages).toHaveLength(0);

    // And the stale queued watchdog message to `lead` was retracted to `cancelled`!
    const leadMsgsAfter = daemon.delivery
      .listMessages('m-heal', 20)
      .filter((m) => m.toNode === 'lead');
    expect(leadMsgsAfter[0]?.status).toBe('cancelled');
  });

  test('Queued message cancellation works via REST & CLI (`muho message cancel`), and hook mergers strip obsolete Muho Stop hooks while preserving user Stop hooks', async () => {
    // 1) Hook mergers clean up old Muho Stop entries while keeping user third-party Stop entries
    const legacyCodex = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: 'echo user-stop' }] },
          { hooks: [{ type: 'command', _muho_managed: true, command: '# muho-managed-hook\nmuho _hook stop' }] },
        ],
      },
    });
    const cleanedCodex = mergeGatedCodexHooks(legacyCodex);
    expect(cleanedCodex.hooks?.Stop).toHaveLength(1);
    expect(cleanedCodex.hooks?.Stop?.[0]?.hooks[0]?.command).toBe('echo user-stop');

    const legacyClaude = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', _muho_managed: true, command: '# muho-managed-hook\nmuho _hook stop' }] },
        ],
      },
    });
    expect(mergeGatedClaudeHooks(legacyClaude).hooks?.Stop).toBeUndefined();
    expect(mergeGatedKimiHooks('')).not.toContain('event = "Stop"');

    // 2) Message cancellation via CLI & REST
    const home = makeTmpDir('muho-m1-cancel-');
    const ws = makeTmpDir('muho-m1-ws3-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);

    const tBusy = await hc.terminalRun({ cwd: ws });
    tBusy.status = { state: 'working' };
    const tIdle = await hc.terminalRun({ cwd: ws });
    tIdle.status = { state: 'idle' };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-cancel', name: 'Cancel Test', background: '' },
        nodes: [
          {
            id: 'busy_node',
            description: 'Busy worker',
            parent: null,
            hc: { machine: 'local', space: 'm-cancel', tag: 'busy', address: tBusy.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'busy' },
          },
          {
            id: 'idle_node',
            description: 'Idle worker',
            parent: null,
            hc: { machine: 'local', space: 'm-cancel', tag: 'idle', address: tIdle.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'idle' },
          },
        ],
      }),
    );
    daemon.store.patchNodeRuntime('m-cancel', 'busy_node', {
      address: tBusy.address,
      hcStatus: 'working',
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('m-cancel', 'idle_node', {
      address: tIdle.address,
      hcStatus: 'idle',
      reconcileState: 'synced',
    });

    const queuedReceipt = daemon.delivery.enqueueMessage({
      missionId: 'm-cancel',
      fromNode: 'operator:superagent',
      toNode: 'busy_node',
      content: 'Wait, hold off on this refactor!',
    });
    expect(queuedReceipt.status).toBe('queued');

    // Cancel via `muho message cancel <id>` CLI
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runCli(['message', 'cancel', queuedReceipt.message_id, '--json'], {
      cwd: ws,
      env: { MUHO_HOME: home },
      isTty: false,
      stdout: (s) => stdout.push(s),
      stderr: (s) => stderr.push(s),
      readStdin: async () => '',
    });
    expect(code).toBe(0);
    expect(JSON.parse(stdout.join('')).cancelled).toBe(true);

    // Even when busy_node becomes idle later, the cancelled message is NEVER delivered
    tBusy.status = { state: 'idle' };
    await daemon.delivery.flushTarget('m-cancel', 'busy_node');
    expect(
      hc.sentMessages.filter((m) => m.text.includes('Wait, hold off on this refactor!')),
    ).toHaveLength(0);

    // Already delivered message returns 409 Conflict when attempting cancel
    const deliveredReceipt = daemon.delivery.enqueueMessage({
      missionId: 'm-cancel',
      fromNode: 'operator:superagent',
      toNode: 'idle_node',
      content: 'Run unit tests',
    });
    await daemon.delivery.flushTarget('m-cancel', 'idle_node');
    const conflictRes = await fetch(
      `${info.url}/api/ui/messages/${encodeURIComponent(deliveredReceipt.message_id)}/cancel`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${info.token}`,
          'Content-Type': 'application/json',
        },
      },
    );
    expect(conflictRes.status).toBe(409);
  });

  test('root node entering finished NEVER creates a Priority Inbox item, while child finished still alerts parent and returning live heals stale Pure Terminal alerts', async () => {
    const home = makeTmpDir('muho-fin-inbox-');
    const ws = makeTmpDir('muho-fin-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    const tRootTerm = await hc.terminalRun({ cwd: ws });
    const tRootAgent = await hc.terminalRun({ cwd: ws });
    const tChildTerm = await hc.terminalRun({ cwd: ws });

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-fin', name: 'Finished Quiet Mission', background: '' },
        nodes: [
          {
            id: 'Dev-env',
            description: 'Top-level Pure Terminal',
            parent: null,
            hc: { machine: 'local', space: 'm-fin', tag: 'Dev-env', address: tRootTerm.address },
            workspace: { path: ws, isolation: 'none' },
            agent: null,
          },
          {
            id: 'Dev',
            description: 'Top-level Agent',
            parent: null,
            hc: { machine: 'local', space: 'm-fin', tag: 'Dev', address: tRootAgent.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
          {
            id: 'Child-term',
            description: 'Child Pure Terminal under Dev',
            parent: 'Dev',
            hc: { machine: 'local', space: 'm-fin', tag: 'Child-term', address: tChildTerm.address },
            workspace: { path: ws, isolation: 'none' },
            agent: null,
          },
        ],
      }),
    );

    // 1. Root Pure Terminal `Dev-env` finishes -> MUST NOT create a Priority Inbox ("待拍板") item
    const resRootTerm = await daemon.subs.handleNodeTransition({
      missionId: 'm-fin',
      nodeId: 'Dev-env',
      state: 'finished',
      status: null,
      previousState: 'live',
      previousStatus: null,
      previousTurn: 0,
      currentTurn: 0,
    });
    expect(resRootTerm.createdInboxIds).toEqual([]);
    expect(daemon.subs.listInbox('m-fin')).toHaveLength(0);

    // 2. Root Agent `Dev` finishes -> ALSO MUST NOT create a Priority Inbox ("待拍板") item
    const resRootAgent = await daemon.subs.handleNodeTransition({
      missionId: 'm-fin',
      nodeId: 'Dev',
      state: 'finished',
      status: null,
      previousState: 'live',
      previousStatus: 'idle',
      previousTurn: 1,
      currentTurn: 1,
    });
    expect(resRootAgent.createdInboxIds).toEqual([]);
    expect(daemon.subs.listInbox('m-fin')).toHaveLength(0);

    // 3. Child Pure Terminal `Child-term` finishes -> STILL notifies its Agent parent `Dev`
    const resChild = await daemon.subs.handleNodeTransition({
      missionId: 'm-fin',
      nodeId: 'Child-term',
      state: 'finished',
      status: null,
      previousState: 'live',
      previousStatus: null,
      previousTurn: 0,
      currentTurn: 0,
    });
    expect(resChild.notifiedParents).toEqual(['Dev']);
    expect(resChild.createdInboxIds).toEqual([]);

    // 4. Stale open `error` item on Pure Terminal heals automatically when returning `finished -> live` (status=null) or via restart
    const legacyAlert = daemon.subs.createInboxItem({
      missionId: 'm-fin',
      nodeId: 'Dev-env',
      kind: 'error',
      title: 'Node "Dev-env" finished',
      question: 'Please inspect the terminal or provide guidance to unblock this node.',
    });
    expect(daemon.subs.listInbox('m-fin').map((i) => i.id)).toContain(legacyAlert.id);

    const healLive = await daemon.subs.handleNodeTransition({
      missionId: 'm-fin',
      nodeId: 'Dev-env',
      state: 'live',
      status: null,
      previousState: 'finished',
      previousStatus: null,
      previousTurn: 0,
      currentTurn: 0,
    });
    expect(healLive.autoResolvedIds).toContain(legacyAlert.id);
    expect(daemon.subs.listInbox('m-fin')).toHaveLength(0);

    // 5. Restarting via /resume also auto-resolves any open state-bound error item
    daemon.subs.createInboxItem({
      missionId: 'm-fin',
      nodeId: 'Dev-env',
      kind: 'error',
      title: 'Node "Dev-env" error',
      question: 'Inspect terminal',
    });
    expect(daemon.subs.listInbox('m-fin')).toHaveLength(1);
    const restartRes = await fetch(`${info.url}/api/ui/missions/m-fin/nodes/Dev-env/resume`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ fresh: true }),
    });
    expect(restartRes.status).toBe(200);
    expect(daemon.subs.listInbox('m-fin')).toHaveLength(0);
  });

  test('open blocked_dialog auto-resolves when terminal exits (finished) and on startup/missed snapshots even when runtime status already matches', async () => {
    const home = makeTmpDir('muho-snap-heal-');
    const ws = makeTmpDir('muho-snap-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    await daemon.start(0);

    const tIdle = await hc.terminalRun({ cwd: ws });
    tIdle.status = { state: 'idle' };
    tIdle.labels = { 'muho.managed': '1', 'muho.mission': 'm-snap', 'muho.node': 'dev-1' };

    const tExit = await hc.terminalRun({ cwd: ws });
    tExit.status = { state: 'blocked', kind: 'auth', msg: 'Sign in required' };
    tExit.labels = { 'muho.managed': '1', 'muho.mission': 'm-snap', 'muho.node': 'dev-2' };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-snap', name: 'Snapshot Heal', background: '' },
        nodes: [
          {
            id: 'dev-1',
            description: 'Node already idle in DB',
            parent: null,
            hc: { machine: 'local', space: 'm-snap', tag: 'dev-1', address: tIdle.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
          {
            id: 'dev-2',
            description: 'Node that exits while blocked',
            parent: null,
            hc: { machine: 'local', space: 'm-snap', tag: 'dev-2', address: tExit.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    // 1) dev-1 is already `idle` in DB, yet has a stale open blocked_dialog + open need_human
    daemon.store.patchNodeRuntime('m-snap', 'dev-1', {
      address: tIdle.address,
      hcStatus: 'idle',
      lastTurn: tIdle.turn,
      reconcileState: 'synced',
    });
    const staleAuth1 = daemon.subs.createInboxItem({
      missionId: 'm-snap',
      nodeId: 'dev-1',
      kind: 'blocked_dialog',
      title: 'Node "dev-1" blocked (auth)',
      summary: 'Sign in required',
      question: 'Please inspect the terminal or provide guidance to unblock this node.',
    });
    const human1 = daemon.subs.createInboxItem({
      missionId: 'm-snap',
      nodeId: 'dev-1',
      kind: 'need_human',
      title: 'Approve migration',
      question: 'Proceed?',
    });

    // Trigger applyTerminalSnapshot (same path as startup initialTerminals & onMissed)
    (daemon as unknown as { applyTerminalSnapshot: (t: typeof tIdle) => void }).applyTerminalSnapshot(
      tIdle,
    );

    const openAfterSnap = daemon.subs.listInbox('m-snap');
    expect(openAfterSnap.map((i) => i.id)).toEqual([human1.id]);
    const resolvedAuth1 = daemon.subs
      .listInbox('m-snap', { includeResolved: true })
      .find((i) => i.id === staleAuth1.id);
    expect(resolvedAuth1?.autoResolved).toBe(true);

    // 2) dev-2 transitions from blocked -> finished: blocked_dialog auto-resolves
    daemon.store.patchNodeRuntime('m-snap', 'dev-2', {
      address: tExit.address,
      hcStatus: 'blocked',
      reconcileState: 'synced',
    });
    const staleAuth2 = daemon.subs.createInboxItem({
      missionId: 'm-snap',
      nodeId: 'dev-2',
      kind: 'blocked_dialog',
      title: 'Node "dev-2" blocked (auth)',
      summary: 'Sign in required',
      question: 'Please inspect the terminal or provide guidance to unblock this node.',
    });
    const finishRes = await daemon.subs.handleNodeTransition({
      missionId: 'm-snap',
      nodeId: 'dev-2',
      state: 'finished',
      status: null,
      previousState: 'live',
      previousStatus: 'blocked',
      previousTurn: 0,
      currentTurn: 0,
    });
    expect(finishRes.autoResolvedIds).toContain(staleAuth2.id);
    expect(daemon.subs.listInbox('m-snap').map((i) => i.id)).toEqual([human1.id]);
  });
});
