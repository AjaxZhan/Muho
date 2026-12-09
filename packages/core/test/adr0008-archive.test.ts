import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { getHarnessAdapter, MuhoDaemon } from '../src/index.ts';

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
    expect(nativeData.launchedArgv.slice(0, 3)).toEqual([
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
});
