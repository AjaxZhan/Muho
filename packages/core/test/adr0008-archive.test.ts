import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import {
  buildThinClientScript,
  getHarnessAdapter,
  MuhoDaemon,
  reconcileMission,
  unwrapShellWrappedArgv,
} from '../src/index.ts';

const tmpDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function makeTmpDir(prefix = 'muho-adr8-'): string {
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

describe('ADR-0008: Session-Centric Archiving & Multi-Harness Native Resume', () => {
  test('HarnessAdapters produce exact native resume CLI argv for codex, claude, agy, and pi', () => {
    const baseCtx = {
      missionId: 'm1',
      effectiveWorkspacePath: '/work/doc',
      nodeToken: 'tok',
      developerInstructions: 'Follow rules',
    };
    const assets = { remoteBinDir: '/home/u/.muho/bin' };

    const codex = getHarnessAdapter('codex').buildResumeArgv(
      {
        ...baseCtx,
        node: {
          id: 'n1',
          description: '',
          parent: null,
          hc: { machine: 'local', space: 'm1', tag: 't1', address: null },
          workspace: { path: '/work/doc', isolation: 'none' },
          agent: {
            client: 'codex',
            session_id: 's-codex',
            role: 'r',
            config: { model: 'gpt-5-codex', effort: 'high' },
          },
        },
      },
      's-codex',
      assets,
    );
    expect(codex.argv[0]).toBe('codex');
    expect(codex.argv).toContain('--no-daemon');
    expect(codex.argv.slice(-2)).toEqual(['resume', 's-codex']);

    const claude = getHarnessAdapter('claude').buildResumeArgv(
      {
        ...baseCtx,
        node: {
          id: 'n2',
          description: '',
          parent: null,
          hc: { machine: 'local', space: 'm1', tag: 't2', address: null },
          workspace: { path: '/work/doc', isolation: 'none' },
          agent: {
            client: 'claude',
            session_id: 's-claude',
            role: 'r',
            config: { model: 'claude-opus-4-6' },
          },
        },
      },
      's-claude',
      assets,
    );
    expect(claude.argv.slice(0, 3)).toEqual(['claude', '--resume', 's-claude']);

    const agy = getHarnessAdapter('agy').buildResumeArgv(
      {
        ...baseCtx,
        node: {
          id: 'n3',
          description: '',
          parent: null,
          hc: { machine: 'local', space: 'm1', tag: 't3', address: null },
          workspace: { path: '/work/doc', isolation: 'none' },
          agent: {
            client: 'agy',
            session_id: 'conv-nsfc',
            role: 'r',
            config: { model: 'gemini-4-neon' },
          },
        },
      },
      'conv-nsfc',
      assets,
    );
    expect(agy.argv.slice(0, 3)).toEqual(['agy', '--conversation', 'conv-nsfc']);

    const pi = getHarnessAdapter('pi').buildResumeArgv(
      {
        ...baseCtx,
        node: {
          id: 'n4',
          description: '',
          parent: null,
          hc: { machine: 'local', space: 'm1', tag: 't4', address: null },
          workspace: { path: '/work/doc', isolation: 'none' },
          agent: { client: 'pi', session_id: 's-pi', role: 'r' },
        },
      },
      's-pi',
      assets,
    );
    expect(pi.argv.slice(0, 3)).toEqual(['pi', '--session', 's-pi']);
  });

  test('deleting and archiving promote direct children and notify only their Agents', async () => {
    const home = makeTmpDir();
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
    const missionId = 'promotion';
    const base = `${info.url}/api/ui/missions/${missionId}/nodes`;
    const child = await hc.terminalRun({ labels: { 'muho.parent': 'middle' } });
    const shell = await hc.terminalRun({ labels: { 'muho.parent': 'middle' } });
    const node = (id: string, parent: string | null, address: string | null = null) => ({
      id,
      parent,
      hc: { machine: 'local', space: missionId, tag: id, address },
      workspace: { path: home, isolation: 'none' },
      agent: id === 'shell' ? null : { client: 'codex', session_id: 'session-' + id, role: id },
    });
    daemon.store.createMission(MissionFileSchema.parse({
      mission: { id: missionId, name: 'Promotion' },
      nodes: [
        node('root', null),
        node('middle', 'root'),
        node('child', 'middle', child.address),
        node('shell', 'middle', shell.address),
        node('stopped', 'middle'),
        node('grandchild', 'child'),
        node('under_shell', 'shell'),
      ],
    }));
    daemon.subs.registerSubscription({ missionId, parentNode: 'middle', childNode: 'child' });
    const notices = () => daemon.delivery.listMessages(missionId)
      .filter((message) => message.fromNode === 'system:topology');
    const checkParents = (parent: string | null) => {
      const nodes = daemon.store.readMissionYaml(missionId).nodes;
      for (const id of ['child', 'stopped', parent ? 'shell' : 'under_shell']) {
        expect(nodes.find((n) => n.id === id)?.parent).toBe(parent);
        expect(daemon.store.getNodeRow(missionId, id)?.parentId).toBe(parent);
      }
      expect(nodes.find((n) => n.id === 'grandchild')?.parent).toBe('child');
      expect(daemon.store.getNodeRow(missionId, 'child')?.sessionId).toBe('session-child');
      expect(daemon.store.getNodeRow(missionId, 'stopped')?.hcAddress).toBeNull();
      expect<string | undefined>(child.labels['muho.parent']).toBe(parent ?? undefined);
      expect<string | undefined>(shell.labels['muho.parent']).toBe(parent ?? undefined);
      expect(shell.state).toBe('live');
    };

    const deleted = await fetch(`${base}/middle?kill_terminal=true`, { method: 'DELETE', headers });
    expect(deleted.status).toBe(200);
    await daemon.delivery.flushTarget(missionId, 'child');
    checkParents('root');
    expect(daemon.subs.listSubscriptions(missionId, 'child')).toHaveLength(0);
    expect(notices().map((m) => m.toNode).sort()).toEqual(['child', 'stopped']);
    expect(hc.sentMessages).toHaveLength(1);
    const sent = hc.sentMessages[0]!;
    expect(sent.terminal).toBe(child.address);
    expect(sent.text).toContain('<muho_msg');
    expect(sent.text).toContain('relation="system"');
    expect(sent.text).toContain('kind="notice"');
    expect(sent.text).toContain('reply="none"');
    expect(sent.text).toContain('父节点 middle 已删除，你的新父节点是 root');
    expect(sent.text).toContain('无需操作或回复');
    expect((await fetch(`${base}/middle`, { method: 'DELETE', headers })).status).toBe(404);
    expect(notices()).toHaveLength(2);

    const caller = daemon.auth.issueNodeToken(missionId, 'root');
    const removedShell = await fetch(`${info.url}/api/agent/terminal/rm`, {
      method: 'POST',
      headers: { ...headers, Authorization: `Bearer ${caller}` },
      body: JSON.stringify({ target: 'shell', kill_terminal: false }),
    });
    expect(removedShell.status).toBe(200);
    expect(daemon.store.getNodeRow(missionId, 'under_shell')?.parentId).toBe('root');
    expect(notices().filter((message) => message.toNode === 'under_shell')).toHaveLength(1);
    expect(shell.state).toBe('live');

    hc.setTerminalStatus(child.address, { state: 'working' });
    const archived = await fetch(`${base}/root/archive`, { method: 'POST', headers, body: '{}' });
    expect(archived.status).toBe(201);
    await daemon.delivery.flushTarget(missionId, 'child');
    checkParents(null);
    expect(hc.sentMessages).toHaveLength(1);
    const pending = notices().filter((m) => m.status === 'queued');
    expect(pending.map((m) => m.toNode).sort()).toEqual(['child', 'stopped', 'under_shell']);
    for (const message of pending) {
      expect(message.body).toContain('父节点 root 已归档，你已成为根节点');
      expect(message.body).toContain('无需操作或回复');
      expect(message.expectsReply).toBe(false);
      expect(message.deliveryMode).toBe('queued');
    }
    hc.setTerminalStatus(child.address, { state: 'idle' });
    await daemon.delivery.flushTarget(missionId, 'child');
    expect(hc.sentMessages).toHaveLength(2);
    expect(hc.sentMessages[1]?.text).toContain('已成为根节点');
  });

  test('archives temporary AGY proposal node without deleting user files, restores natively via --conversation, and supports cross-client Context-Bootstrap fallback', async () => {
    const home = makeTmpDir();
    const proposalDir = makeTmpDir('nsfc-proposal-');
    writeFileSync(join(proposalDir, 'draft.md'), '# NSFC 2027 Draft');

    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Create mission with an AGY temporary node and a Pure Terminal node
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'lab-misc', name: 'Lab Misc', background: 'Ad-hoc advisor tasks' },
        nodes: [
          {
            id: 'proposal_helper',
            description: '导师申报书初稿',
            parent: null,
            hc: { machine: 'local', space: 'lab-misc', tag: 'prop', address: null },
            workspace: { path: proposalDir, isolation: 'none' },
            agent: {
              client: 'agy',
              session_id: 'conv_nsfc_2027',
              role: '撰写申报书',
              config: { model: 'gemini-4-neon', effort: 'high' },
            },
          },
          {
            id: 'raw_term',
            description: 'Plain shell',
            parent: null,
            hc: { machine: 'local', space: 'lab-misc', tag: 'sh', address: null },
            workspace: { path: proposalDir, isolation: 'none' },
            agent: null,
          },
        ],
      }),
    );

    // Reconcile to spawn terminals
    const recRes = await fetch(`${info.url}/api/ui/missions/lab-misc/reconcile?dry_run=false`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(recRes.status).toBe(200);

    // Seed remote session transcript so SessionMirror flushes real turns before archive
    const remoteTranscript = '/tmp/agy-conv-nsfc.jsonl';
    await hc.fileWrite({
      path: remoteTranscript,
      data: `${JSON.stringify({ role: 'user', text: '请帮导师写立项依据' })}\n${JSON.stringify({ role: 'assistant', text: '已完成立项依据初稿并写入 draft.md' })}\n`,
    });
    daemon.mirror.bindSession({
      missionId: 'lab-misc',
      nodeId: 'proposal_helper',
      machine: 'local',
      sessionId: 'conv_nsfc_2027',
      remotePath: remoteTranscript,
    });

    // Archiving a Pure Terminal Node MUST fail with 400
    const badArchive = await fetch(`${info.url}/api/ui/missions/lab-misc/nodes/raw_term/archive`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(badArchive.status).toBe(400);

    // Archive `proposal_helper`
    const prevAddr = daemon.store.getNodeRow('lab-misc', 'proposal_helper')?.hcAddress as string;
    const arcRes = await fetch(
      `${info.url}/api/ui/missions/lab-misc/nodes/proposal_helper/archive`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: '导师国家自然基金申报书初稿',
          summary: '完成立项依据与技术路线，草稿在 draft.md',
          tags: ['proposal', 'nsfc'],
        }),
      },
    );
    expect(arcRes.status).toBe(201);
    const { archive } = (await arcRes.json()) as {
      archive: { archive_id: string; resume_mode: string; session_id: string };
    };
    expect(archive.resume_mode).toBe('native');
    expect(archive.session_id).toBe('conv_nsfc_2027');

    // Verify PTY killed, node removed from mission.yaml, user draft.md UNTOUCHED!
    expect((await hc.terminalGet(prevAddr)).state).toBe('finished');
    expect(
      daemon.store.readMissionYaml('lab-misc').nodes.some((n) => n.id === 'proposal_helper'),
    ).toBe(false);
    expect(existsSync(join(proposalDir, 'draft.md'))).toBe(true);

    // Global search finds archive + transcript turns
    const lsRes = await fetch(`${info.url}/api/ui/archives?q=申报书&client=agy`, { headers });
    expect(lsRes.status).toBe(200);
    const lsData = (await lsRes.json()) as { archives: Array<{ archive_id: string }> };
    expect(lsData.archives.map((a) => a.archive_id)).toContain(archive.archive_id);

    const showRes = await fetch(`${info.url}/api/ui/archives/${archive.archive_id}?tail=10`, {
      headers,
    });
    const showData = (await showRes.json()) as { turns: Array<{ text: string }> };
    expect(showData.turns.length).toBe(2);

    // 1) Native restore (same machine, client=agy, workspace) -> launches `agy --conversation conv_nsfc_2027`
    const restoreNative = await fetch(`${info.url}/api/ui/archives/${archive.archive_id}/restore`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(restoreNative.status).toBe(201);
    const nativeData = (await restoreNative.json()) as {
      node: { id: string };
      restoreMode: string;
      launchedArgv: string[];
    };
    expect(nativeData.restoreMode).toBe('native');
    expect(nativeData.node.id).toBe('proposal_helper_r1');
    expect(unwrapShellWrappedArgv(nativeData.launchedArgv).slice(0, 3)).toEqual([
      'agy',
      '--conversation',
      'conv_nsfc_2027',
    ]);

    // 2) Cross-client restore (agy -> claude) -> automatically switches to `context_bootstrap` fallback!
    const restoreFallback = await fetch(
      `${info.url}/api/ui/archives/${archive.archive_id}/restore`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ node_id: 'proposal_claude', client: 'claude' }),
      },
    );
    expect(restoreFallback.status).toBe(201);
    const fbData = (await restoreFallback.json()) as {
      restoreMode: string;
      fallbackReason: string;
      launchedArgv: string[];
    };
    expect(fbData.restoreMode).toBe('context_bootstrap');
    expect(fbData.fallbackReason).toContain('client_changed');
    expect(fbData.launchedArgv[0]).toBe('claude');
    expect(fbData.launchedArgv).not.toContain('--resume');
    const bootstrapMsgs = daemon.delivery
      .listMessages('lab-misc')
      .filter((m) => m.fromNode === 'system:archive' && m.toNode === 'proposal_claude');
    expect(bootstrapMsgs.length).toBe(1);
    expect(bootstrapMsgs[0].body).toContain('导师国家自然基金申报书初稿');
  });

  test('ephemeral Kanban completion auto-archives session, and Mission delete archives active sessions into global storage restorable to another Mission', async () => {
    const home = makeTmpDir();
    const workDir = makeTmpDir('ephem-work-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-src', name: 'Source Mission', background: '' },
        scheduler: {
          enabled: true,
          dispatcher_node: 'dispatcher',
          max_concurrent_nodes: 2,
          max_rework_rounds: 2,
        },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            hc: { machine: 'local', space: 'm-src', tag: 'disp', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-disp', role: 'dispatcher' },
          },
          {
            id: 'tmp_worker',
            description: 'Ephemeral worker',
            parent: 'dispatcher',
            node_role: 'normal',
            lifecycle: 'ephemeral',
            hc: { machine: 'local', space: 'm-src', tag: 'tmp', address: null },
            workspace: { path: workDir, isolation: 'none' },
            agent: { client: 'codex', session_id: 's-tmp-1', role: 'worker' },
          },
        ],
      }),
    );

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-dest', name: 'Dest Mission', background: '' },
        nodes: [],
      }),
    );

    await fetch(`${info.url}/api/ui/missions/m-src/reconcile?dry_run=false`, {
      method: 'POST',
      headers,
      body: '{}',
    });

    // Complete ephemeral card -> auto-archives `tmp_worker` via ADR-0008 handler!
    await fetch(`${info.url}/api/ui/missions/m-src/kanban/cards`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'KB-10',
        title: 'One-off cleanup task',
        status: 'running',
        assignee_node: 'tmp_worker',
        lifecycle: 'ephemeral',
      }),
    });
    await fetch(`${info.url}/api/ui/missions/m-src/kanban/cards/KB-10`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'done' }),
    });

    expect(daemon.store.getNodeRow('m-src', 'tmp_worker')).toBeUndefined();
    const ephemArcs = daemon.archives.listArchives({ tag: 'KB-10' });
    expect(ephemArcs.length).toBe(1);
    expect(ephemArcs[0].session_id).toBe('s-tmp-1');

    // Delete `m-src` with keep_terminals=false & archive_sessions=true:
    // dispatcher's terminal MUST survive with stripped labels AND its session MUST be archived to global storage!
    const dispAddr = daemon.store.getNodeRow('m-src', 'dispatcher')?.hcAddress as string;
    const delRes = await fetch(
      `${info.url}/api/ui/missions/m-src?kill_terminals=false&archive_sessions=true&purge_files=true`,
      { method: 'DELETE', headers },
    );
    expect(delRes.status).toBe(200);
    const delData = (await delRes.json()) as { archivedSessions: string[] };
    expect(delData.archivedSessions.length).toBe(1);

    const dispTerm = await hc.terminalGet(dispAddr);
    expect(dispTerm.state).toBe('live');
    expect(dispTerm.labels['muho.managed']).toBeUndefined();

    // Restore deleted mission's archived session into `m-dest`!
    const restoreToDest = await fetch(
      `${info.url}/api/ui/archives/${delData.archivedSessions[0]}/restore`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ mission_id: 'm-dest', node_id: 'revived_lead' }),
      },
    );
    expect(restoreToDest.status).toBe(201);
    const revived = (await restoreToDest.json()) as {
      node: { id: string; missionId: string };
      restoreMode: string;
    };
    expect(revived.node.id).toBe('revived_lead');
    expect(revived.node.missionId).toBe('m-dest');
    expect(revived.restoreMode).toBe('native');
  });

  test('QA regressions: /api/* auth guard, pre-existing archive migration on Mission delete, empty agent archive body, thin-client tags, and reconciler default launch', async () => {
    const muhoHome = makeTmpDir();
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome, hc, port: 0, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const opHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        schema_version: 1,
        mission: { id: 'sec-m', name: 'Security & Migration' },
        nodes: [
          {
            id: 'lead',
            description: 'Lead',
            parent: null,
            hc: { machine: 'local', space: 'main', tag: 'n' },
            workspace: { path: '/tmp', isolation: 'none' },
            agent: { client: 'codex', role: 'Lead' },
          },
          {
            id: 'pre_arc',
            description: 'Archived before delete',
            parent: 'lead',
            hc: { machine: 'local', space: 'main', tag: 'n' },
            workspace: { path: '/tmp', isolation: 'none' },
            agent: { client: 'claude', role: 'Helper' },
          },
        ],
      }),
    );

    const nodeToken = daemon.auth.issueNodeToken('sec-m', 'lead');
    const nodeHeaders = {
      Authorization: `Bearer ${nodeToken}`,
      'Content-Type': 'application/json',
    };

    // Blocker #1: /api/* aliases MUST reject unauthenticated (401) and Node-token (403) requests
    const protectedEndpoints: Array<[string, string]> = [
      ['GET', '/api/archives'],
      ['GET', '/api/models'],
      ['GET', '/api/global/agents-md'],
      ['GET', '/api/harnesses'],
      ['GET', '/api/fs/dirs'],
      ['POST', '/api/auth/bootstrap-code'],
    ];
    for (const [method, path] of protectedEndpoints) {
      const noAuth = await fetch(`${info.url}${path}`, { method });
      expect(noAuth.status).toBe(401);
      const asNode = await fetch(`${info.url}${path}`, { method, headers: nodeHeaders });
      expect(asNode.status).toBe(403);
    }

    // Major #2: pre-existing archived session retains transcript turns after origin Mission delete
    // (both with archive_sessions=true&purge_files=true and with archive_sessions=false)
    daemon.store.patchNodeRuntime('sec-m', 'pre_arc', { sessionId: 'sess-pre-1' });
    const mirrorDir = join(daemon.store.missionRoot('sec-m'), 'sessions');
    mkdirSync(mirrorDir, { recursive: true });
    writeFileSync(
      join(mirrorDir, 'sess-pre-1.jsonl'),
      `${JSON.stringify({ role: 'user', text: 'Draft outline' })}\n${JSON.stringify({ role: 'assistant', text: 'Done outline' })}\n`,
      'utf8',
    );
    const arcRes = await fetch(`${info.url}/api/ui/missions/sec-m/nodes/pre_arc/archive`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({ title: 'Pre-archived session' }),
    });
    expect(arcRes.status).toBe(201);
    const { archive: preArc } = (await arcRes.json()) as { archive: { archive_id: string } };

    // Delete Mission with archive_sessions=false & purge_files=true -> pre-existing archive MUST migrate & survive!
    const delNoArc = await fetch(
      `${info.url}/api/ui/missions/sec-m?archive_sessions=false&purge_files=true`,
      { method: 'DELETE', headers: opHeaders },
    );
    expect(delNoArc.status).toBe(200);

    const showAfterDelete = await fetch(
      `${info.url}/api/ui/archives/${preArc.archive_id}?tail=10`,
      {
        headers: opHeaders,
      },
    );
    expect(showAfterDelete.status).toBe(200);
    const showData = (await showAfterDelete.json()) as {
      archive: { origin_mission_deleted: boolean };
      turns: Array<{ text: string }>;
    };
    expect(showData.archive.origin_mission_deleted).toBe(true);
    expect(showData.turns.length).toBe(2);

    // Minor #8: POST /api/agent/node/archive with empty body MUST NOT throw 500
    daemon.store.createMission(
      MissionFileSchema.parse({
        schema_version: 1,
        mission: { id: 'empty-body-m', name: 'Empty Body' },
        nodes: [
          {
            id: 'solo',
            description: 'Solo',
            parent: null,
            hc: { machine: 'local', space: 'main', tag: 'n' },
            workspace: { path: '/tmp', isolation: 'none' },
            agent: { client: 'agy', role: 'Solo' },
          },
        ],
      }),
    );
    const soloToken = daemon.auth.issueNodeToken('empty-body-m', 'solo');
    const emptyBodyRes = await fetch(`${info.url}/api/agent/node/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${soloToken}` },
    });
    expect(emptyBodyRes.status).toBe(201);

    // Minor #9: Thin client passes POSIX `sh -n`, documents `node archive`, and parses `--tag`/`--tags` live
    const thinPath = join(muhoHome, 'muho-thin.sh');
    writeFileSync(thinPath, buildThinClientScript(), { mode: 0o755 });
    execFileSync('sh', ['-n', thinPath]);
    const helpOut = execFileSync('sh', [thinPath, '--help'], {
      encoding: 'utf8',
      env: { ...process.env, MUHO_NODE_TOKEN: soloToken },
    });
    expect(helpOut).toContain('node archive');

    daemon.store.createMission(
      MissionFileSchema.parse({
        schema_version: 1,
        mission: { id: 'thin-tags-m', name: 'Thin Tags' },
        nodes: [
          {
            id: 'thin_n',
            description: 'Thin Node',
            parent: null,
            hc: { machine: 'local', space: 'main', tag: 'n' },
            workspace: { path: '/tmp', isolation: 'none' },
            agent: { client: 'codex', role: 'Thin' },
          },
        ],
      }),
    );
    const thinToken = daemon.auth.issueNodeToken('thin-tags-m', 'thin_n');
    const proc = Bun.spawn(
      [
        'sh',
        thinPath,
        'node',
        'archive',
        '--title',
        'Thin Tagged',
        '--tag',
        'alpha',
        '--tag',
        'beta',
        '--tags',
        'gamma,delta',
      ],
      {
        env: {
          ...process.env,
          MUHO_HUB_URL: info.url,
          MUHO_NODE_TOKEN: thinToken,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const thinArcOut = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const thinArcJson = JSON.parse(thinArcOut) as { archive: { tags: string[] } };
    expect(thinArcJson.archive.tags).toEqual(['alpha', 'beta', 'gamma', 'delta']);

    // Minor #11: reconciler defaultResolveLaunch supports claude/agy/pi adapters
    const recHc = new MockHcClient();
    const recRes = await reconcileMission({
      missionId: 'rec-harnesses',
      hc: recHc,
      desiredNodes: [
        {
          id: 'n_claude',
          description: '',
          parent: null,
          hc: { machine: 'local', space: 'main', tag: 'n', address: null },
          workspace: { path: '/tmp', isolation: 'none' },
          agent: { client: 'claude', session_id: null, role: 'C' },
        },
        {
          id: 'n_agy',
          description: '',
          parent: null,
          hc: { machine: 'local', space: 'main', tag: 'n', address: null },
          workspace: { path: '/tmp', isolation: 'none' },
          agent: { client: 'agy', session_id: null, role: 'A' },
        },
      ],
    });
    expect(recRes.applied.length).toBe(2);
    const terms = await recHc.terminalList({ all: true });
    expect(terms.some((t) => t.argv?.[0] === 'claude')).toBe(true);
    expect(terms.some((t) => t.argv?.[0] === 'agy')).toBe(true);
  });

  test('QA regressions: git-worktree provisioning on reconcile, worktree-status dirty check, non-zero dropWorktree fallback, purge_files worktree cleanup, and restore rollback', async () => {
    const muhoHome = makeTmpDir('muho-adr8-wt-');
    const repoDir = realpathSync(makeTmpDir('muho-adr8-repo-'));
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'qa@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'QA'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'README.md'), '# hello\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const hc = new MockHcClient();
    // Run real local commands for git/rm in machineExec (base64 stdout/stderr matching hc 0.1.23)
    hc.machineExec = async (opts) => {
      const argv = opts.argv ?? [];
      try {
        const stdout = execFileSync(argv[0], argv.slice(1), {
          cwd: opts.cwd ?? repoDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(stdout, 'utf8').toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 1,
        };
      } catch (err) {
        const e = err as { status?: number; stdout?: string; stderr?: string };
        return {
          code: e.status ?? 1,
          signal: null,
          stdout: Buffer.from(String(e.stdout ?? ''), 'utf8').toString('base64'),
          stderr: Buffer.from(String(e.stderr ?? ''), 'utf8').toString('base64'),
          truncated: false,
          timed_out: false,
          ms: 1,
        };
      }
    };

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      maxNodesPerMission: 3,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Major #4: Reconcile MUST provision `.muho-worktrees/<mission>/<node>` even when syncNodesToDb set default effectiveWorkspacePath
    daemon.store.createMission(
      MissionFileSchema.parse({
        schema_version: 1,
        mission: { id: 'wt-qa', name: 'Worktree QA' },
        nodes: [
          {
            id: 'wt_node',
            description: 'Worktree Worker',
            parent: null,
            hc: { machine: 'local', space: 'main', tag: 'n' },
            workspace: { path: repoDir, isolation: 'git-worktree' },
            agent: { client: 'codex', role: 'Worker' },
          },
          {
            id: 'runner',
            parent: 'wt_node',
            hc: { machine: 'local', space: 'main', tag: 'runner' },
            workspace: { path: repoDir, inherit_from: 'wt_node' },
            agent: null,
          },
        ],
      }),
    );

    const recRes = await fetch(`${info.url}/api/ui/missions/wt-qa/reconcile`, {
      method: 'POST',
      headers,
    });
    expect(recRes.status).toBe(200);
    const expectedWtPath = join(repoDir, '.muho-worktrees', 'wt-qa', 'wt_node');
    expect(existsSync(expectedWtPath)).toBe(true);
    expect(daemon.store.getNodeRow('wt-qa', 'wt_node')?.effectiveWorkspacePath).toBe(
      expectedWtPath,
    );
    const runner = daemon.store.getNodeRow('wt-qa', 'runner')!;
    expect((await hc.terminalGet(runner.hcAddress!)).cwd).toBe(expectedWtPath);
    const restart = await fetch(`${info.url}/api/ui/missions/wt-qa/nodes/runner/resume`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspace: muhoHome }),
    });
    expect(restart.status).toBe(200);
    const moved = daemon.store.getNodeRow('wt-qa', 'runner')!;
    expect(moved.inheritFrom).toBeNull();
    expect((await hc.terminalGet(moved.hcAddress!)).cwd).toBe(muhoHome);

    // Minor #10: worktree-status reports clean, then dirty after uncommitted file creation
    const cleanSt = await (
      await fetch(`${info.url}/api/ui/missions/wt-qa/nodes/wt_node/worktree-status`, { headers })
    ).json();
    expect((cleanSt as { dirty: boolean }).dirty).toBe(false);

    writeFileSync(join(expectedWtPath, 'dirty.txt'), 'uncommitted\n', 'utf8');
    const dirtySt = await (
      await fetch(`${info.url}/api/ui/missions/wt-qa/nodes/wt_node/worktree-status`, { headers })
    ).json();
    expect((dirtySt as { dirty: boolean; changedFilesCount: number }).dirty).toBe(true);
    expect((dirtySt as { changedFilesCount: number }).changedFilesCount).toBe(1);

    // Major #3: DELETE mission?archive_sessions=true&purge_files=true MUST remove `.muho-worktrees/wt-qa`,
    // keep main repo intact, and record `worktree_preserved: false`!
    const delRes = await fetch(
      `${info.url}/api/ui/missions/wt-qa?archive_sessions=true&purge_files=true`,
      { method: 'DELETE', headers },
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { archivedSessions: string[] };
    expect(delBody.archivedSessions.length).toBe(1);
    expect(existsSync(join(repoDir, '.muho-worktrees', 'wt-qa'))).toBe(false);
    expect(existsSync(join(repoDir, 'README.md'))).toBe(true);
    const archivedWt = daemon.archives.getArchive(delBody.archivedSessions[0]);
    expect(archivedWt?.worktree_preserved).toBe(false);

    // Minor #6: dropWorktree fallback to `rm -rf` when `git worktree remove` returns non-zero exit code
    const bogusWtDir = join(repoDir, '.muho-worktrees', 'wt-fallback', 'w1');
    mkdirSync(bogusWtDir, { recursive: true });
    writeFileSync(join(bogusWtDir, 'temp.txt'), 'x', 'utf8');
    daemon.store.createMission(
      MissionFileSchema.parse({
        schema_version: 1,
        mission: { id: 'wt-fallback', name: 'Worktree Fallback' },
        nodes: [
          {
            id: 'w1',
            description: 'Non-registered wt dir',
            parent: null,
            hc: { machine: 'local', space: 'main', tag: 'n' },
            workspace: { path: repoDir, isolation: 'git-worktree' },
            agent: { client: 'codex', role: 'W' },
          },
        ],
      }),
    );
    const fbArc = await fetch(`${info.url}/api/ui/missions/wt-fallback/nodes/w1/archive`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ drop_worktree: true }),
    });
    expect(fbArc.status).toBe(201);
    expect(existsSync(bogusWtDir)).toBe(false);

    // Minor #7: restoreArchive rolls back mission.yaml if spawn fails
    const origRun = hc.terminalRun.bind(hc);
    hc.terminalRun = async () => {
      throw new Error('simulated spawn failure');
    };
    const failRestore = await fetch(
      `${info.url}/api/ui/archives/${delBody.archivedSessions[0]}/restore`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ mission_id: 'wt-fallback', node_id: 'should_rollback' }),
      },
    );
    expect(failRestore.status).toBe(400);
    expect(daemon.store.getNodeRow('wt-fallback', 'should_rollback')).toBeUndefined();
    expect(
      daemon.store.readMissionYaml('wt-fallback').nodes.some((n) => n.id === 'should_rollback'),
    ).toBe(false);
    hc.terminalRun = origRun;
  });
});
