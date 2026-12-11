import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import type { NodeConfig } from '@muho/shared';
import {
  buildManagedLabels,
  computeReconcilePlan,
  MuhoDaemon,
  reconcileMission,
} from '../src/index.ts';

async function startTestDaemon() {
  const muhoHome = mkdtempSync(join(tmpdir(), 'muho-adopt-'));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome,
    hc,
    port: 0,
    enableBackgroundLoops: false,
  });
  const info = await daemon.start(0);
  return {
    muhoHome,
    hc,
    daemon,
    info,
    headers: {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    },
    async cleanup() {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    },
  };
}

describe('Adopt existing hc-core / Herdr terminals', () => {
  test('reconciler preserves Herdr labels on adopted nodes, detects cross-mission conflict, and does not auto-respawn exited adopted terminals', async () => {
    const hc = new MockHcClient();
    const feTerm = await hc.terminalRun({
      cwd: '/work/my-app/frontend',
      argv: ['npm', 'run', 'dev'],
      labels: {
        'herdr.space': 'sp_myapp_01',
        'herdr.tab': 'tb_frontend_01',
        'herdr.seen': '7',
        where: 'my-app / frontend',
      },
    });

    const adoptedNode: NodeConfig = {
      id: 'frontend_dev',
      description: 'npm run dev',
      parent: null,
      ownership: 'adopted',
      hc: {
        machine: 'local',
        space: 'my-app',
        tag: 'frontend',
        address: feTerm.address,
      },
      workspace: { path: '/work/my-app/frontend', isolation: 'none' },
      agent: null,
    };

    // buildManagedLabels for adopted node must NOT emit where/herdr.*
    const labels = buildManagedLabels('m-web', adoptedNode, {
      forLabelUpdate: true,
      herdrSpaceId: 'sp_other',
    });
    expect(labels['muho.managed']).toBe('1');
    expect(labels['muho.ownership']).toBe('adopted');
    expect(labels.where).toBeUndefined();
    expect(labels['herdr.space']).toBeUndefined();
    expect(labels['herdr.tab']).toBeUndefined();

    // First reconcile hot-labels the existing live terminal without spawning a second one
    const r1 = await reconcileMission({
      missionId: 'm-web',
      desiredNodes: [adoptedNode],
      hc,
    });
    expect(r1.applied).toHaveLength(1);
    expect(r1.applied[0].action).toBe('hot_label');
    expect(r1.applied[0].hcAddress).toBe(feTerm.address);
    expect(r1.after[0].state).toBe('synced');

    // Herdr placement labels remain untouched
    const live = await hc.terminalGet(feTerm.address);
    expect(live.labels['herdr.space']).toBe('sp_myapp_01');
    expect(live.labels['herdr.tab']).toBe('tb_frontend_01');
    expect(live.labels['herdr.seen']).toBe('7');
    expect(live.labels.where).toBe('my-app / frontend');
    expect(live.labels['muho.mission']).toBe('m-web');
    expect(live.labels['muho.ownership']).toBe('adopted');

    // Another mission attempting to claim the same terminal triggers a conflict (never hot_label)
    const conflictPlan = computeReconcilePlan('m-other', [adoptedNode], [live], []);
    expect(conflictPlan[0].state).toBe('drifted');
    expect(conflictPlan[0].action).toBe('cold_restart');
    expect(conflictPlan[0].detail).toContain('m-web');

    // If adopted terminal exits, reconciler reports stopped with action='none' (no blind respawn)
    await hc.terminalKill(feTerm.address);
    const r2 = await reconcileMission({
      missionId: 'm-web',
      desiredNodes: [adoptedNode],
      hc,
      respawnStopped: true,
    });
    expect(r2.applied).toHaveLength(0);
    expect(r2.after[0].state).toBe('stopped');
    expect(r2.after[0].action).toBe('none');
  });

  test('daemon discovers Herdr terminals, batch-adopts frontend/backend dev servers without interrupting them, reads output, and detaches cleanly on delete', async () => {
    const env = await startTestDaemon();
    try {
      const base = env.info.url;

      // Pre-existing live terminals running under Herdr space `my-app`
      const feTerm = await env.hc.terminalRun({
        cwd: '/work/my-app/web',
        argv: ['npm', 'run', 'dev'],
        labels: {
          'herdr.space': 'sp_myapp',
          'herdr.tab': 'tb_fe',
          'herdr.seen': '3',
          where: 'my-app / frontend',
        },
      });
      const beTerm = await env.hc.terminalRun({
        cwd: '/work/my-app/api',
        argv: ['uvicorn', 'app.main:app', '--reload'],
        labels: {
          'herdr.space': 'sp_myapp',
          'herdr.tab': 'tb_be',
          'herdr.seen': '5',
          where: 'my-app / backend',
        },
      });

      // Create Mission A and Mission B
      const createA = await fetch(`${base}/api/ui/missions`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'fullstack', name: 'Fullstack Dev', background: 'Reuse dev servers' },
            nodes: [],
          },
        }),
      });
      expect(createA.status).toBe(201);
      const createB = await fetch(`${base}/api/ui/missions`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'other-mission', name: 'Other', background: '' },
            nodes: [],
          },
        }),
      });
      expect(createB.status).toBe(201);

      // 1) Discover live hc terminals
      const discoverRes = await fetch(
        `${base}/api/ui/hc/terminals?space=my-app&unmanaged_only=true`,
        { headers: env.headers },
      );
      expect(discoverRes.status).toBe(200);
      const discovered = (await discoverRes.json()) as {
        terminals: Array<{
          address: string;
          herdrSpaceName: string | null;
          herdrTag: string | null;
          managedBy: unknown;
        }>;
      };
      expect(discovered.terminals).toHaveLength(2);
      expect(discovered.terminals.map((t) => t.address).sort()).toEqual(
        [feTerm.address, beTerm.address].sort(),
      );
      expect(discovered.terminals.every((t) => t.herdrSpaceName === 'my-app')).toBe(true);
      expect(discovered.terminals.every((t) => t.managedBy === null)).toBe(true);

      // 2) Batch adopt both terminals into Mission `fullstack`
      const adoptRes = await fetch(`${base}/api/ui/missions/fullstack/nodes/adopt`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({
          terminals: [
            { address: feTerm.address, node_id: 'frontend_dev' },
            { address: beTerm.address, node_id: 'backend_api' },
          ],
        }),
      });
      expect(adoptRes.status).toBe(201);
      const adoptBody = (await adoptRes.json()) as { ok: boolean; adopted: Array<{ id: string }> };
      expect(adoptBody.ok).toBe(true);
      expect(adoptBody.adopted.map((n) => n.id)).toEqual(['frontend_dev', 'backend_api']);

      // Verify terminals stayed live, Herdr labels untouched, Muho labels applied
      const feLive = await env.hc.terminalGet(feTerm.address);
      const beLive = await env.hc.terminalGet(beTerm.address);
      expect(feLive.state).toBe('live');
      expect(beLive.state).toBe('live');
      expect(feLive.labels.where).toBe('my-app / frontend');
      expect(feLive.labels['herdr.space']).toBe('sp_myapp');
      expect(feLive.labels['herdr.tab']).toBe('tb_fe');
      expect(feLive.labels['muho.mission']).toBe('fullstack');
      expect(feLive.labels['muho.node']).toBe('frontend_dev');
      expect(feLive.labels['muho.ownership']).toBe('adopted');

      // Snapshot reflects ownership='adopted' and synced state
      const snapRes = await fetch(`${base}/api/ui/missions/fullstack`, { headers: env.headers });
      const snap = (await snapRes.json()) as {
        nodes: Array<{
          id: string;
          ownership: string;
          reconcile_state: string;
          hc: { address: string };
        }>;
      };
      expect(snap.nodes).toHaveLength(2);
      expect(snap.nodes.every((n) => n.ownership === 'adopted')).toBe(true);
      expect(snap.nodes.every((n) => n.reconcile_state === 'synced')).toBe(true);

      // 3) Cross-mission adopt attempt is rejected with 409 conflict
      const conflictRes = await fetch(`${base}/api/ui/missions/other-mission/nodes/adopt`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({ address: feTerm.address }),
      });
      expect(conflictRes.status).toBe(409);

      // 4) Agent in same mission can read adopted terminal output via /api/agent/terminal/read
      env.hc.setScreen(
        beTerm.address,
        'INFO: Uvicorn running on http://127.0.0.1:8000\nINFO: Application startup complete.',
      );
      const nodeToken = env.daemon.auth.issueNodeToken('fullstack', 'frontend_dev');
      const readRes = await fetch(`${base}/api/agent/terminal/read`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nodeToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target: 'backend_api', lines: 50 }),
      });
      expect(readRes.status).toBe(200);
      const readBody = (await readRes.json()) as { node_id: string; text: string };
      expect(readBody.node_id).toBe('backend_api');
      expect(readBody.text).toContain('Uvicorn running');

      // 5) Deleting single adopted node with kill_terminal=false detaches cleanly (strips muho.* labels, keeps process alive)
      const delNodeRes = await fetch(
        `${base}/api/ui/missions/fullstack/nodes/frontend_dev?kill_terminal=false`,
        { method: 'DELETE', headers: env.headers },
      );
      expect(delNodeRes.status).toBe(200);
      const feAfterDetach = await env.hc.terminalGet(feTerm.address);
      expect(feAfterDetach.state).toBe('live');
      expect(feAfterDetach.labels['muho.mission']).toBeUndefined();
      expect(feAfterDetach.labels['muho.managed']).toBeUndefined();
      expect(feAfterDetach.labels['muho.ownership']).toBeUndefined();
      expect(feAfterDetach.labels['herdr.space']).toBe('sp_myapp');
      expect(feAfterDetach.labels.where).toBe('my-app / frontend');

      // 6) Deleting entire Mission (even with default kill_terminals=true) preserves remaining adopted terminal!
      const delMissionRes = await fetch(`${base}/api/ui/missions/fullstack`, {
        method: 'DELETE',
        headers: env.headers,
      });
      expect(delMissionRes.status).toBe(200);
      const beAfterMissionDel = await env.hc.terminalGet(beTerm.address);
      expect(beAfterMissionDel.state).toBe('live');
      expect(beAfterMissionDel.labels['muho.mission']).toBeUndefined();
      expect(beAfterMissionDel.labels['herdr.space']).toBe('sp_myapp');
      expect(beAfterMissionDel.labels.where).toBe('my-app / backend');
    } finally {
      await env.cleanup();
    }
  });

  test('auto-detects running Harness Agents & foreground cwd, topologically sorts batch adopt, bridges node-env/bootstrap, and preserves adopted agents on mission delete', async () => {
    const env = await startTestDaemon();
    try {
      const base = env.info.url;

      const codexLead = await env.hc.terminalRun({
        cwd: '/Users/dev/shell-start',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_muho',
          'herdr.tab': 'tb_lead',
          where: 'muho / 实现设备增删管理与详情页 | muho',
        },
      });
      codexLead.status = { app: 'codex', state: 'idle' };
      codexLead.title = '实现设备增删管理与详情页 | muho';
      codexLead.foreground = {
        name: 'codex',
        argv: ['codex', '--yolo'],
        cwd: '/Users/dev/tools/muho',
        pid: 11729,
      };

      const claudeWorker = await env.hc.terminalRun({
        cwd: '/Users/dev/tools/muho',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_muho',
          'herdr.tab': 'tb_glossary',
          where: 'muho / 开发AI编程术语即时解释工具 | muho',
        },
      });
      claudeWorker.status = { app: 'claude', state: 'idle' };
      claudeWorker.title = '开发AI编程术语即时解释工具 | muho';
      claudeWorker.foreground = {
        name: 'claude',
        argv: ['claude', '--dangerously-skip-permissions'],
        cwd: '/Users/dev/tools/muho',
        pid: 22001,
      };

      const bunTerm = await env.hc.terminalRun({
        cwd: '/Users/dev/tools/muho',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_muho',
          'herdr.tab': 'tb_bun',
          where: 'muho / Bun',
        },
      });
      bunTerm.status = null;
      bunTerm.title = 'bun run dev:desktop';
      bunTerm.foreground = {
        name: 'bun',
        argv: ['bun', 'run', 'dev:desktop'],
        cwd: '/Users/dev/tools/muho',
        pid: 53905,
      };

      const createRes = await fetch(`${base}/api/ui/missions`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'muho-live', name: 'Muho Live', background: 'Adopt Herdr Space' },
            nodes: [],
          },
        }),
      });
      expect(createRes.status).toBe(201);

      // 1) Tag substring discovery & detectedClient / effectiveCwd
      const tagRes = await fetch(
        `${base}/api/ui/hc/terminals?space=muho&tag=${encodeURIComponent('术语')}&unmanaged_only=true`,
        { headers: env.headers },
      );
      expect(tagRes.status).toBe(200);
      const tagBody = (await tagRes.json()) as {
        terminals: Array<{ address: string; detectedClient: string | null; effectiveCwd: string }>;
      };
      expect(tagBody.terminals).toHaveLength(1);
      expect(tagBody.terminals[0].address).toBe(claudeWorker.address);
      expect(tagBody.terminals[0].detectedClient).toBe('claude');
      expect(tagBody.terminals[0].effectiveCwd).toBe('/Users/dev/tools/muho');

      // 2) Cycle in adopt batch is rejected with 400
      const cycleRes = await fetch(`${base}/api/ui/missions/muho-live/nodes/adopt`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({
          terminals: [
            { address: codexLead.address, node_id: 'node_a', parent: 'node_b' },
            { address: claudeWorker.address, node_id: 'node_b', parent: 'node_a' },
          ],
        }),
      });
      expect(cycleRes.status).toBe(400);

      // 3) Out-of-order batch adopt (children listed BEFORE parent) succeeds in topological order
      const adoptRes = await fetch(`${base}/api/ui/missions/muho-live/nodes/adopt`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({
          bootstrap: true,
          terminals: [
            { address: bunTerm.address, node_id: 'dev_server', parent: 'glossary_dev' },
            {
              address: claudeWorker.address,
              node_id: 'glossary_dev',
              parent: 'device_mgr',
              role: 'AI术语工具开发',
            },
            {
              address: codexLead.address,
              node_id: 'device_mgr',
              role: '设备管理负责人',
              node_role: 'dispatcher',
            },
          ],
        }),
      });
      expect(adoptRes.status).toBe(201);
      const adoptBody = (await adoptRes.json()) as {
        ok: boolean;
        adopted: Array<{
          id: string;
          parentId: string | null;
          client: string | null;
          workspacePath: string;
          nodeRole: string;
        }>;
        bootstrapped: string[];
        nodeEnvPaths: Record<string, string>;
      };
      expect(adoptBody.ok).toBe(true);
      expect(adoptBody.adopted.map((n) => n.id)).toEqual([
        'device_mgr',
        'glossary_dev',
        'dev_server',
      ]);
      expect(adoptBody.adopted[0].client).toBe('codex');
      expect(adoptBody.adopted[0].workspacePath).toBe('/Users/dev/tools/muho');
      expect(adoptBody.adopted[0].nodeRole).toBe('dispatcher');
      expect(adoptBody.adopted[1].client).toBe('claude');
      expect(adoptBody.adopted[1].parentId).toBe('device_mgr');
      expect(adoptBody.adopted[2].client).toBeNull();
      expect(adoptBody.adopted[2].parentId).toBe('glossary_dev');

      // Agent nodes got node-env files & bootstrap messages; pure terminal did not
      expect(adoptBody.bootstrapped).toEqual(['device_mgr', 'glossary_dev']);
      expect(existsSync(adoptBody.nodeEnvPaths.device_mgr)).toBe(true);
      expect(existsSync(adoptBody.nodeEnvPaths.glossary_dev)).toBe(true);
      expect(adoptBody.nodeEnvPaths.dev_server).toBeUndefined();

      // Flush delivery and verify bootstrap notice was delivered into live agent PTYs
      await env.daemon.delivery.flushTarget('muho-live', 'device_mgr');
      expect(
        env.hc.sentMessages.some(
          (m) =>
            m.terminal === codexLead.address && m.text.includes('muho --as muho-live/device_mgr'),
        ),
      ).toBe(true);

      // 4) Deleting mission preserves ALL adopted terminals (including adopted Agents!) and cleans up node-env files
      const delRes = await fetch(`${base}/api/ui/missions/muho-live`, {
        method: 'DELETE',
        headers: env.headers,
      });
      expect(delRes.status).toBe(200);
      expect((await env.hc.terminalGet(codexLead.address)).state).toBe('live');
      expect((await env.hc.terminalGet(claudeWorker.address)).state).toBe('live');
      expect((await env.hc.terminalGet(bunTerm.address)).state).toBe('live');
      expect((await env.hc.terminalGet(codexLead.address)).labels['muho.mission']).toBeUndefined();
      expect((await env.hc.terminalGet(codexLead.address)).labels['herdr.space']).toBe('sp_muho');
      expect(existsSync(adoptBody.nodeEnvPaths.device_mgr)).toBe(false);

      // Built-in muho skill includes progressive-disclosure pointer and references/adopt-herdr-tabs.md
      const skillMdPath = join(env.muhoHome, 'skills', 'muho', 'SKILL.md');
      const adoptRefPath = join(
        env.muhoHome,
        'skills',
        'muho',
        'references',
        'adopt-herdr-tabs.md',
      );
      expect(existsSync(skillMdPath)).toBe(true);
      expect(existsSync(adoptRefPath)).toBe(true);
      expect(readFileSync(skillMdPath, 'utf8')).toContain('references/adopt-herdr-tabs.md');
      expect(readFileSync(adoptRefPath, 'utf8')).toContain(
        'muho node adopt -m <mission_id> --plan -',
      );
    } finally {
      await env.cleanup();
    }
  });
});
