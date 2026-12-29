import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { MuhoDaemon } from '../src/daemon/server.ts';

const cleanupDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function makeTmpDir(prefix = 'muho-reg-'): string {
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

describe('Cold-start delivery readiness & ephemeral lifecycle guardrails', () => {
  async function setupAgyReview(blockedDebounceMs = 0) {
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: makeTmpDir(),
      hc,
      enableBackgroundLoops: false,
      blockedDebounceMs,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const cwd = makeTmpDir();
    const term = await hc.terminalRun({
      cwd,
      labels: { 'muho.managed': '1', 'muho.mission': 'review', 'muho.node': 'writer' },
    });
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'review', name: 'Review', background: '' },
        nodes: [
          {
            id: 'writer',
            parent: null,
            description: 'Writer',
            hc: { machine: 'local', space: 'review', tag: 'writer', address: term.address },
            workspace: { path: cwd, isolation: 'none' },
            agent: { client: 'agy', session_id: null, role: 'writer' },
          },
        ],
      }),
    );
    daemon.store.patchNodeRuntime('review', 'writer', {
      address: term.address,
      reconcileState: 'synced',
    });
    const blocked = { app: 'antigravity', state: 'blocked', kind: 'permission' } as const;
    const screen =
      '1 artifact · /artifact to review\n────────────\n> \n────────────\n? for shortcuts    auto · Gemini Neon · high\n';
    const bridge = daemon as unknown as {
      handleHcEvent(event: {
        type: string;
        terminal: string;
        data: { status: typeof term.status };
      }): Promise<void>;
    };
    const update = () =>
      bridge.handleHcEvent({
        type: 'status',
        terminal: term.address,
        data: { status: term.status },
      });
    return { daemon, hc, term, info, blocked, screen, update };
  }

  test('rechecks Agy after the composer renders without a second status event', async () => {
    const { daemon, hc, term, blocked, screen, update } = await setupAgyReview(35);
    term.status = blocked;
    hc.setScreen(term.address, 'Rendering...');
    await update();
    expect(daemon.store.getNodeRow('review', 'writer')?.hcStatus).toBe('blocked');
    daemon.delivery.enqueueMessage({
      missionId: 'review',
      toNode: 'writer',
      fromNode: 'operator:superagent',
      content: 'Next task',
    });
    await daemon.delivery.flushTarget('review', 'writer');
    expect(hc.sentMessages).toHaveLength(0);

    // Only PTY output changes. The OSC status stays blocked/permission.
    hc.setScreen(term.address, screen);
    await Bun.sleep(90);
    expect(daemon.subs.listInbox('review', { includeResolved: true })).toHaveLength(0);
    expect(daemon.store.getNodeRow('review', 'writer')?.hcStatus).toBe('done');
    expect(hc.sentMessages).toHaveLength(1);
    expect(hc.sentMessages[0]?.text).toContain('Next task');

    // A genuine prompt still escalates exactly once, with the latest reason.
    hc.setScreen(term.address, 'Allow command? [y/n]');
    await update();
    term.status = { ...blocked, kind: 'auth', msg: 'Sign in required' };
    await update();
    await Bun.sleep(90);
    const alerts = daemon.subs.listInbox('review');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.summary).toBe('Sign in required');
    expect(hc.sentMessages).toHaveLength(1);
  });

  test('an Agy recheck cannot approve a draft or an actual review dialog', async () => {
    const { daemon, hc, term, blocked, screen, update } = await setupAgyReview(30);
    term.status = blocked;
    hc.setScreen(term.address, screen.replace('> ', '> draft'));
    await update();
    hc.setScreen(term.address, `${screen}Approve changes? [y/n]`);
    await Bun.sleep(80);
    expect(daemon.store.getNodeRow('review', 'writer')?.hcStatus).toBe('blocked');
    expect(daemon.subs.listInbox('review')).toHaveLength(1);
    expect(hc.sentMessages).toHaveLength(0);
  });

  test('only a live, empty Agy artifact composer releases queued work and clears the dialog', async () => {
    const { daemon, hc, term, info, blocked, screen, update } = await setupAgyReview();
    term.status = { ...blocked, msg: 'Allow bash?' };
    hc.setScreen(term.address, screen);
    await update();
    expect(daemon.subs.listInbox('review')).toHaveLength(1);
    const enqueue = (content: string) =>
      daemon.delivery.enqueueMessage({
        missionId: 'review',
        toNode: 'writer',
        fromNode: 'operator:superagent',
        content,
      });
    const first = enqueue('Review the design');
    enqueue('Preserve the filename');
    const flush = () => daemon.delivery.flushTarget('review', 'writer');
    await flush();
    for (const status of [
      { ...blocked, app: 'codex' },
      { ...blocked, kind: 'question' as const },
      { ...blocked, kind: 'auth' as const },
    ]) {
      term.status = status;
      expect((await flush()).status).toBe('deferred');
    }
    term.status = blocked;
    for (const text of ['', screen.replace('> ', '> draft'), `${screen}Allow command? [y/n]`]) {
      hc.setScreen(term.address, text);
      expect((await flush()).status).toBe('deferred');
    }
    const read = hc.terminalRead.bind(hc);
    hc.terminalRead = async () => {
      throw new Error('unavailable');
    };
    expect((await flush()).status).toBe('deferred');
    let reads = 0;
    hc.terminalRead = async () => (++reads === 1 ? screen : 'Allow command?');
    expect((await flush()).status).toBe('deferred');
    expect(hc.sentMessages).toHaveLength(0);
    const withdrawn = enqueue('withdrawn during the probe');
    hc.terminalRead = async (...args) => {
      daemon.delivery.cancelMessage(withdrawn.message_id);
      return read(...args);
    };
    const send = hc.terminalSend.bind(hc);
    hc.terminalSend = async (params) => {
      expect(daemon.delivery.cancelMessage(first.message_id)).toMatchObject({
        cancelled: false,
        currentStatus: 'delivering',
      });
      return send(params);
    };
    hc.setScreen(term.address, screen);
    await update();
    await flush();
    expect(daemon.store.getNodeRow('review', 'writer')?.hcStatus).toBe('done');
    expect(daemon.subs.listInbox('review')).toHaveLength(0);
    expect(hc.sentMessages).toHaveLength(1);
    expect(hc.sentMessages[0]?.text).toContain('count="2"');
    expect(hc.sentMessages[0]?.text).not.toContain('withdrawn during the probe');
    expect(hc.sentMessages[0]?.force).toBe(true);
    expect(term.status.state).toBe('blocked');
    const res = await fetch(`${info.url}/api/ui/missions/review`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const snap = (await res.json()) as { nodes: { hc_status: string; queued_messages: number }[] };
    expect(snap.nodes[0]).toMatchObject({ hc_status: 'done', queued_messages: 0 });
  });

  test('defers delegated OSC-7501 agent (agy/codex) delivery while status === null and flushes immediately once idle arrives', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('work-agy-');
    const hc = new MockHcClient();
    // Simulate real cold-starting `agy` TUI: process already exec'd (foreground is `agy`, not shell),
    // but Antigravity CLI has NOT emitted its first OSC 7501 `idle` status yet (`status === null`).
    const origRun = hc.terminalRun.bind(hc);
    hc.terminalRun = async (params) => {
      const term = await origRun(params);
      if (params.labels?.['muho.node'] === 'agy-verify') {
        term.status = null;
        term.foreground = { name: 'agy', argv: ['agy', '--dangerously-skip-permissions'] };
      }
      return term;
    };

    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'flux-lumen', name: 'Flux', background: '' },
        nodes: [
          {
            id: 'Dev',
            description: 'Persistent dev node',
            parent: null,
            node_role: 'normal',
            lifecycle: 'normal',
            hc: { machine: 'local', space: 'flux-lumen', tag: 'Dev', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    const devToken = daemon.auth.issueNodeToken('flux-lumen', 'Dev');
    const delRes = await fetch(`${info.url}/api/agent/delegate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${devToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        node_id: 'agy-verify',
        machine: 'local',
        workspace: workDir,
        client: 'agy',
        node_role: 'review',
        role: 'Independent verifier',
        task: 'Verify agent runtime end-to-end',
      }),
    });
    expect(delRes.status).toBe(201);

    // Flush immediately while `agy` is still booting (`status === null`): MUST defer (0 PTY writes!)
    const deferred = await daemon.delivery.flushTarget('flux-lumen', 'agy-verify');
    expect(deferred.status).toBe('deferred');
    expect(deferred.delivered).toBe(0);
    expect(hc.sentMessages).toHaveLength(0);

    // Even an urgent steer must NOT blast into a booting OSC-7501 TUI while status === null
    daemon.delivery.enqueueMessage({
      missionId: 'flux-lumen',
      fromNode: 'Dev',
      toNode: 'agy-verify',
      content: 'Urgent check while booting',
      urgent: true,
    });
    const deferredSteer = await daemon.delivery.flushTarget('flux-lumen', 'agy-verify');
    expect(deferredSteer.status).toBe('deferred');
    expect(hc.sentMessages).toHaveLength(0);

    // Once `agy` finishes mounting and emits its first OSC 7501 `idle`, messages flush cleanly!
    const agyRow = daemon.store.getNodeRow('flux-lumen', 'agy-verify');
    const agyAddr = agyRow?.hcAddress;
    expect(agyAddr).toBeTruthy();
    if (!agyAddr) throw new Error('expected agy-verify hcAddress');
    hc.setTerminalStatus(agyAddr, { state: 'idle' });
    const delivered = await daemon.delivery.flushTarget('flux-lumen', 'agy-verify');
    expect(delivered.status).toBe('delivered');
    expect(delivered.delivered).toBe(2);
    expect(hc.sentMessages).toHaveLength(1);
    expect(hc.sentMessages[0]?.text).toContain('Verify agent runtime end-to-end');
    expect(hc.sentMessages[0]?.text).toContain('Urgent check while booting');
  });

  test('non-OSC-7501 harness (pi) waits briefly during startup grace when status === null and delivers after settle', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('work-pi-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    await daemon.start(0);

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-pi', name: 'Pi Mission', background: '' },
        nodes: [
          {
            id: 'pi-worker',
            description: 'Pi agent',
            parent: null,
            hc: { machine: 'local', space: 'm-pi', tag: 'pi-worker', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'pi', session_id: null, role: 'worker' },
          },
        ],
      }),
    );

    const term = await hc.terminalRun({
      cwd: workDir,
      argv: ['pi'],
      labels: { 'muho.managed': '1', 'muho.mission': 'm-pi', 'muho.node': 'pi-worker' },
    });
    term.status = null;
    term.created_ms = Date.now();
    term.foreground = { name: 'pi', argv: ['pi'] };
    daemon.store.patchNodeRuntime('m-pi', 'pi-worker', {
      address: term.address,
      reconcileState: 'synced',
    });

    daemon.delivery.enqueueMessage({
      missionId: 'm-pi',
      fromNode: 'user:web',
      toNode: 'pi-worker',
      content: 'Run pi analysis',
    });

    // Right after spawn (< 3000ms grace), must defer
    const firstTry = await daemon.delivery.flushTarget('m-pi', 'pi-worker');
    expect(firstTry.status).toBe('deferred');
    expect(hc.sentMessages).toHaveLength(0);

    // Once past startup grace, delivers cleanly even though pi never emits OSC 7501
    term.created_ms = Date.now() - 5_000;
    const secondTry = await daemon.delivery.flushTarget('m-pi', 'pi-worker');
    expect(secondTry.status).toBe('delivered');
    expect(hc.sentMessages).toHaveLength(1);
    expect(hc.sentMessages[0]?.text).toContain('Run pi analysis');
  });

  test('SuperAgent defers queued prompts while OSC-7501 terminal is cold-starting (status === null)', async () => {
    const home = makeTmpDir();
    const hc = new MockHcClient();
    const origRun = hc.terminalRun.bind(hc);
    hc.terminalRun = async (params) => {
      const term = await origRun(params);
      if (params.labels?.['muho.operator_id'] === '_superagent') {
        term.status = null;
        term.foreground = { name: 'agy', argv: ['agy'] };
      }
      return term;
    };

    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    await daemon.start(0);
    daemon.superagent.updateConfig({ client: 'agy' });

    const submitted = await daemon.superagent.sendUserMessage({ text: 'Check mission status' });
    expect(submitted.delivery).toBe('queued');
    expect(hc.sentMessages).toHaveLength(0);

    const opRow = daemon.store.getOperatorSession('_superagent');
    const opAddr = opRow?.hcAddress;
    expect(opAddr).toBeTruthy();
    if (!opAddr) throw new Error('expected _superagent hcAddress');
    hc.setTerminalStatus(opAddr, { state: 'idle' });
    await daemon.superagent.onRuntimeTransition(null, 'idle');
    expect(hc.sentMessages).toHaveLength(1);
    expect(hc.sentMessages[0]?.text).toContain('Check mission status');
  });

  test('ephemeral Kanban completion NEVER auto-archives normal nodes, disabled-scheduler missions, self-completing workers, or workers with other open cards', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('work-sched-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Mission 1: scheduler disabled (like flux-lumen), persistent normal node `Dev`
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-manual', name: 'Manual Mission', background: '' },
        scheduler: {
          enabled: false,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 3,
          max_rework_rounds: 2,
        },
        nodes: [
          {
            id: 'Dev',
            description: 'Persistent Dev node',
            parent: null,
            node_role: 'normal',
            lifecycle: 'normal',
            hc: { machine: 'local', space: 'm-manual', tag: 'Dev', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-dev', role: 'dev' },
          },
          {
            id: 'tmp-ephem',
            description: 'Ephemeral worker',
            parent: 'Dev',
            node_role: 'normal',
            lifecycle: 'ephemeral',
            hc: { machine: 'local', space: 'm-manual', tag: 'tmp-ephem', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-tmp', role: 'worker' },
          },
        ],
      }),
    );

    // Even if `Dev` creates a default ephemeral card and marks it done with `--assignee Dev`, Dev MUST survive!
    const devToken = daemon.auth.issueNodeToken('m-manual', 'Dev');
    const devDone = await fetch(`${info.url}/api/agent/kanban/upsert`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'card-agent-runtime',
        title: 'Built-in runtime',
        status: 'done',
        assignee_node: 'Dev',
      }),
    });
    expect(devDone.status).toBe(200);
    expect(daemon.store.getNodeRow('m-manual', 'Dev')).toBeDefined();

    // When scheduler is disabled, operator marking an ephemeral card done also MUST NOT silently archive `tmp-ephem`
    const manualCard = await daemon.kanban.upsertCard('m-manual', {
      id: 'KB-M1',
      title: 'Manual card',
      status: 'done',
      assignee_node: 'tmp-ephem',
      lifecycle: 'ephemeral',
    });
    const manualRes = await daemon.scheduler.handleCardCompleted('m-manual', manualCard, {
      actorNode: 'user:web',
    });
    expect(manualRes.action).toBe('none');
    expect(daemon.store.getNodeRow('m-manual', 'tmp-ephem')).toBeDefined();

    // Mission 2: scheduler enabled — test normal node, self-completing ephemeral worker, and multi-card worker
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-sched', name: 'Scheduled Mission', background: '' },
        scheduler: {
          enabled: true,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 3,
          max_rework_rounds: 2,
        },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            lifecycle: 'normal',
            hc: { machine: 'local', space: 'm-sched', tag: 'disp', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-disp', role: 'dispatcher' },
          },
          {
            id: 'persistent_dev',
            description: 'Persistent role node',
            parent: null,
            node_role: 'normal',
            lifecycle: 'normal',
            hc: { machine: 'local', space: 'm-sched', tag: 'pdev', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-pdev', role: 'dev' },
          },
          {
            id: 'ephem_worker',
            description: 'Ephemeral worker',
            parent: 'dispatcher',
            node_role: 'normal',
            lifecycle: 'ephemeral',
            hc: { machine: 'local', space: 'm-sched', tag: 'ew', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-ew', role: 'worker' },
          },
        ],
      }),
    );

    // 1) Persistent node assigned to an ephemeral card MUST NOT be archived even with scheduler enabled
    const pCard = await daemon.kanban.upsertCard('m-sched', {
      id: 'KB-P1',
      title: 'Persistent work',
      status: 'done',
      assignee_node: 'persistent_dev',
      lifecycle: 'ephemeral',
    });
    const pRes = await daemon.scheduler.handleCardCompleted('m-sched', pCard, {
      actorNode: 'dispatcher',
    });
    expect(pRes.action).toBe('none');
    expect(daemon.store.getNodeRow('m-sched', 'persistent_dev')).toBeDefined();

    // 2) Ephemeral worker marking its OWN card done via agent API MUST NOT self-destruct synchronously
    const ewToken = daemon.auth.issueNodeToken('m-sched', 'ephem_worker');
    await daemon.kanban.upsertCard('m-sched', {
      id: 'KB-E1',
      title: 'First card',
      status: 'running',
      assignee_node: 'ephem_worker',
      lifecycle: 'ephemeral',
    });
    await daemon.kanban.upsertCard('m-sched', {
      id: 'KB-E2',
      title: 'Second card on same worker',
      status: 'running',
      assignee_node: 'ephem_worker',
      lifecycle: 'ephemeral',
    });
    const selfDoneRes = await fetch(`${info.url}/api/agent/kanban/upsert`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ewToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'KB-E1', status: 'done' }),
    });
    expect(selfDoneRes.status).toBe(200);
    expect(daemon.store.getNodeRow('m-sched', 'ephem_worker')).toBeDefined();

    // 3) Even when dispatcher marks KB-E1 done, worker STILL owns open KB-E2 -> MUST NOT archive yet
    const e1Card = daemon.kanban.getCard('m-sched', 'KB-E1');
    expect(e1Card).toBeTruthy();
    if (!e1Card) throw new Error('expected KB-E1');
    const stillBusyRes = await daemon.scheduler.handleCardCompleted('m-sched', e1Card, {
      actorNode: 'dispatcher',
    });
    expect(stillBusyRes.action).toBe('none');
    expect(daemon.store.getNodeRow('m-sched', 'ephem_worker')).toBeDefined();

    // 4) Once dispatcher/operator marks the final open card KB-E2 done -> legitimate ephemeral auto-archive fires!
    const e2DoneRes = await fetch(`${info.url}/api/ui/missions/m-sched/kanban/cards/KB-E2`, {
      method: 'PATCH',
      headers: uiHeaders,
      body: JSON.stringify({ status: 'done' }),
    });
    expect(e2DoneRes.status).toBe(200);
    expect(daemon.store.getNodeRow('m-sched', 'ephem_worker')).toBeUndefined();
  });

  test('archiving or removing a node cancels its queued inbound messages so a restored node never receives stale deliveries', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('work-cancel-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-stale', name: 'Stale Queue Mission', background: '' },
        nodes: [
          {
            id: 'Dev',
            description: 'Dev node',
            parent: null,
            hc: { machine: 'local', space: 'm-stale', tag: 'Dev', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-dev-1', role: 'dev' },
          },
          {
            id: 'Reviewer',
            description: 'Reviewer',
            parent: 'Dev',
            hc: { machine: 'local', space: 'm-stale', tag: 'Reviewer', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'agy', session_id: 's-rev-1', role: 'review' },
          },
        ],
      }),
    );

    await fetch(`${info.url}/api/ui/missions/m-stale/reconcile?dry_run=false`, {
      method: 'POST',
      headers: uiHeaders,
      body: '{}',
    });
    const devAddr = daemon.store.getNodeRow('m-stale', 'Dev')?.hcAddress as string;
    hc.setTerminalStatus(devAddr, { state: 'working', kind: null, msg: 'busy' });

    // Queue a report to busy Dev
    const msg = daemon.delivery.enqueueMessage({
      missionId: 'm-stale',
      fromNode: 'Reviewer',
      toNode: 'Dev',
      content: 'Old verification report from previous life',
    });
    expect(msg.status).toBe('queued');

    // Archive Dev -> queued inbound message MUST be cancelled immediately
    const arcRes = await fetch(`${info.url}/api/ui/missions/m-stale/nodes/Dev/archive`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ title: 'Archived Dev' }),
    });
    expect(arcRes.status).toBe(201);
    const arcData = (await arcRes.json()) as { archive: { archive_id: string } };

    const msgsAfterArchive = daemon.delivery.listMessages('m-stale');
    expect(msgsAfterArchive.find((m) => m.id === msg.message_id)?.status).toBe('cancelled');

    // Restore Dev with the same ID -> old report MUST NOT be delivered to restored Dev
    const restoreRes = await fetch(
      `${info.url}/api/ui/archives/${encodeURIComponent(arcData.archive.archive_id)}/restore`,
      {
        method: 'POST',
        headers: uiHeaders,
        body: JSON.stringify({ mission_id: 'm-stale', node_id: 'Dev' }),
      },
    );
    expect(restoreRes.status).toBe(201);
    const flushAfterRestore = await daemon.delivery.flushTarget('m-stale', 'Dev');
    expect(flushAfterRestore.delivered).toBe(0);
    expect(
      hc.sentMessages.filter((m) => m.text.includes('Old verification report from previous life')),
    ).toHaveLength(0);
  });

  test('cross-machine spawn-terminal, delegate, and restart preserve Muho parent-child subtree management without passing foreign hc parent', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('work-xmachine-');
    const hc = new MockHcClient({
      machines: [
        { name: 'local', state: 'connected' },
        { name: 'devcloud', state: 'connected', target: 'devcloud.internal' },
      ],
    });
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'flux-x', name: 'Cross-machine Mission', background: '' },
        nodes: [
          {
            id: 'Dev',
            description: 'Local Dev node',
            parent: null,
            node_role: 'normal',
            lifecycle: 'normal',
            hc: { machine: 'local', space: 'flux-x', tag: 'Dev', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-dev-x', role: 'dev' },
            permissions: { spawn_machines: ['local', 'devcloud'] },
          },
          {
            id: 'Peer-env',
            description: 'Unrelated top-level terminal on devcloud',
            parent: null,
            hc: { machine: 'devcloud', space: 'flux-x', tag: 'Peer-env', address: null },
            workspace: { path: '/data/project/flux-x', isolation: 'none' },
            agent: null,
          },
        ],
      }),
    );

    const recRes = await fetch(`${info.url}/api/ui/missions/flux-x/reconcile?dry_run=false`, {
      method: 'POST',
      headers: uiHeaders,
      body: '{}',
    });
    expect(recRes.status).toBe(200);

    const devToken = daemon.auth.issueNodeToken('flux-x', 'Dev');
    const devHeaders = {
      Authorization: `Bearer ${devToken}`,
      'Content-Type': 'application/json',
    };

    // 1. Local `Dev` spawns Pure Terminal `Dev-sync` on remote `devcloud`
    const spawnRes = await fetch(`${info.url}/api/agent/spawn-terminal`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        node_id: 'Dev-sync',
        machine: 'devcloud',
        workspace: '/data/project/flux-x',
        replace: true,
      }),
    });
    expect(spawnRes.status).toBe(201);
    const spawnBody = (await spawnRes.json()) as {
      node: { id: string; parentId: string | null; hcMachine: string; hcAddress: string | null };
    };
    expect(spawnBody.node.parentId).toBe('Dev');
    expect(spawnBody.node.hcMachine).toBe('devcloud');
    expect(spawnBody.node.hcAddress).toMatch(/^devcloud\/t\d+$/);
    const syncTerm = await hc.terminalGet(spawnBody.node.hcAddress as string);
    expect(syncTerm.labels['muho.parent']).toBe('Dev');
    expect(syncTerm.parent).toBeNull();

    // 2. Kill `Dev-sync` (simulating `set -e` shell exit); `Dev` MUST be able to restart it cross-machine
    await hc.terminalKill(spawnBody.node.hcAddress as string);
    const restartRes = await fetch(`${info.url}/api/agent/terminal/restart`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ target: 'Dev-sync' }),
    });
    expect(restartRes.status).toBe(200);
    const restartBody = (await restartRes.json()) as { address: string };
    expect(restartBody.address).toMatch(/^devcloud\/t\d+$/);
    expect(restartBody.address).not.toBe(spawnBody.node.hcAddress);
    const restartedTerm = await hc.terminalGet(restartBody.address);
    expect(restartedTerm.labels['muho.parent']).toBe('Dev');

    // 3. `Dev` delegates remote Agent `RemoteWorker` on `devcloud`, which spawns same-machine `RemoteTerm`
    const delRes = await fetch(`${info.url}/api/agent/delegate`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        node_id: 'RemoteWorker',
        machine: 'devcloud',
        workspace: '/data/project/flux-x',
        role: 'Remote runner',
        client: 'codex',
      }),
    });
    expect(delRes.status).toBe(201);
    const workerRow = daemon.store.getNodeRow('flux-x', 'RemoteWorker');
    expect(workerRow?.parentId).toBe('Dev');
    expect(workerRow?.hcAddress).toMatch(/^devcloud\/t\d+$/);

    const workerToken = daemon.auth.issueNodeToken('flux-x', 'RemoteWorker');
    const workerHeaders = {
      Authorization: `Bearer ${workerToken}`,
      'Content-Type': 'application/json',
    };
    const grandRes = await fetch(`${info.url}/api/agent/spawn-terminal`, {
      method: 'POST',
      headers: workerHeaders,
      body: JSON.stringify({
        node_id: 'RemoteTerm',
        machine: 'devcloud',
        workspace: '/data/project/flux-x',
      }),
    });
    expect(grandRes.status).toBe(201);
    const grandRow = daemon.store.getNodeRow('flux-x', 'RemoteTerm');
    expect(grandRow?.parentId).toBe('RemoteWorker');
    const grandTerm = await hc.terminalGet(grandRow?.hcAddress as string);
    expect(grandTerm.labels['muho.parent']).toBe('RemoteWorker');
    // Same-machine remote parent strips `devcloud/` prefix cleanly
    if (!workerRow?.hcAddress) throw new Error('expected worker hcAddress');
    expect(grandTerm.parent).toBe(workerRow.hcAddress.replace(/^devcloud\//, ''));

    // 4. Ancestor `Dev` can manage descendant `RemoteTerm` (restart + rm), while unrelated `Peer-env` remains 403
    const ancestorRestart = await fetch(`${info.url}/api/agent/terminal/restart`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ target: 'RemoteTerm' }),
    });
    expect(ancestorRestart.status).toBe(200);

    const peerRestart = await fetch(`${info.url}/api/agent/terminal/restart`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ target: 'Peer-env' }),
    });
    expect(peerRestart.status).toBe(403);

    const ancestorRm = await fetch(`${info.url}/api/agent/terminal/rm`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({ target: 'RemoteTerm' }),
    });
    expect(ancestorRm.status).toBe(200);
    expect(daemon.store.getNodeRow('flux-x', 'RemoteTerm')).toBeUndefined();
  });

  test('spawn-terminal and delegate roll back mission.yaml and SQLite when terminalRun throws', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('work-rollback-');
    const hc = new MockHcClient({
      machines: [
        { name: 'local', state: 'connected' },
        { name: 'devcloud', state: 'connected', target: 'devcloud.internal' },
      ],
    });
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-rb', name: 'Rollback Mission', background: '' },
        nodes: [
          {
            id: 'Dev',
            description: 'Local Dev',
            parent: null,
            node_role: 'normal',
            lifecycle: 'normal',
            hc: { machine: 'local', space: 'm-rb', tag: 'Dev', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-rb', role: 'dev' },
            permissions: { spawn_machines: ['local', 'devcloud'] },
          },
        ],
      }),
    );

    await fetch(`${info.url}/api/ui/missions/m-rb/reconcile?dry_run=false`, {
      method: 'POST',
      headers: uiHeaders,
      body: '{}',
    });

    const devToken = daemon.auth.issueNodeToken('m-rb', 'Dev');
    const devHeaders = {
      Authorization: `Bearer ${devToken}`,
      'Content-Type': 'application/json',
    };

    const origRun = hc.terminalRun.bind(hc);
    hc.terminalRun = async () => {
      throw new Error('simulated hc spawn failure');
    };

    // 1. spawn-terminal failure MUST roll back cleanly (no ghost node in SQLite or mission.yaml)
    const badSpawn = await fetch(`${info.url}/api/agent/spawn-terminal`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        node_id: 'Ghost-sync',
        machine: 'devcloud',
        workspace: '/data/project/m-rb',
      }),
    });
    expect(badSpawn.status).toBe(502);
    expect(daemon.store.getNodeRow('m-rb', 'Ghost-sync')).toBeUndefined();
    expect(daemon.store.readMissionYaml('m-rb').nodes.some((n) => n.id === 'Ghost-sync')).toBe(
      false,
    );

    // 2. delegate failure MUST roll back cleanly (no ghost node or orphaned subscription)
    const badDelegate = await fetch(`${info.url}/api/agent/delegate`, {
      method: 'POST',
      headers: devHeaders,
      body: JSON.stringify({
        node_id: 'Ghost-worker',
        machine: 'devcloud',
        workspace: '/data/project/m-rb',
        role: 'worker',
      }),
    });
    expect(badDelegate.status).toBe(502);
    expect(daemon.store.getNodeRow('m-rb', 'Ghost-worker')).toBeUndefined();
    expect(daemon.store.readMissionYaml('m-rb').nodes.some((n) => n.id === 'Ghost-worker')).toBe(
      false,
    );
    expect(daemon.subs.listSubscriptions('m-rb', 'Ghost-worker')).toHaveLength(0);

    hc.terminalRun = origRun;
  });
});
