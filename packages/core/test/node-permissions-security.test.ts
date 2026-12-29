import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../src/daemon/server.ts';
import { redactSecrets } from '../src/storage/redact.ts';

describe('Node Permissions & Managed Agent Security Boundaries', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setupDaemon() {
    const tempDir = mkdtempSync(join(tmpdir(), 'muho-sec-nodes-'));
    const muhoHome = join(tempDir, 'muho-home');
    const workspace = join(tempDir, 'workspace');
    mkdirSync(muhoHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });

    const hc = new MockHcClient({
      machines: [
        { name: 'local', state: 'connected' },
        { name: 'gpu1', state: 'connected', target: 'alice@gpu1', via: false },
        { name: 'gpu2', state: 'connected', target: 'alice@gpu2', via: false },
      ],
    });
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(tempDir, { recursive: true, force: true });
    });

    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    const createRes = await fetch(`${info.url}/api/ui/missions`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({
        mission: {
          version: 1,
          mission: { id: 'sec-m', name: 'Security Test', background: '' },
          nodes: [
            {
              id: 'remote_worker',
              description: 'Remote worker on gpu1 (default spawn_machines=self)',
              parent: null,
              hc: { machine: 'gpu1', space: 'sec-m', tag: 'remote_worker', address: null },
              workspace: { path: '/data/work/proj', isolation: 'none' },
              agent: { client: 'codex', session_id: null, role: 'worker' },
            },
            {
              id: 'local_worker',
              description: 'Local worker with explicit gpu1 spawn permission',
              parent: null,
              hc: { machine: 'local', space: 'sec-m', tag: 'local_worker', address: null },
              workspace: { path: workspace, isolation: 'none' },
              agent: { client: 'codex', session_id: null, role: 'coordinator' },
              permissions: { spawn_machines: ['local', 'gpu1'] },
            },
            {
              id: 'peer_term',
              description: 'Pure terminal in same mission',
              parent: null,
              hc: { machine: 'local', space: 'sec-m', tag: 'peer_term', address: null },
              workspace: { path: workspace, isolation: 'none' },
              agent: null,
            },
          ],
          shared: { dir: 'shared' },
        },
      }),
    });
    expect(createRes.status).toBe(201);

    const recRes = await fetch(`${info.url}/api/ui/missions/sec-m/reconcile?dry_run=false`, {
      method: 'POST',
      headers: uiHeaders,
    });
    expect(recRes.status).toBe(200);

    return { daemon, hc, info, uiHeaders, muhoHome, workspace, tempDir };
  }

  test('enforces per-node permissions.spawn_machines on spawn-terminal and delegate, and prevents child escalation', async () => {
    const { daemon, info, uiHeaders, muhoHome } = await setupDaemon();
    const remoteTok = daemon.auth.issueNodeToken('sec-m', 'remote_worker');
    const localTok = daemon.auth.issueNodeToken('sec-m', 'local_worker');

    const agentPost = (token: string, path: string, body: unknown) =>
      fetch(`${info.url}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    // 1. Remote worker (default spawn_machines='self') is blocked from spawning terminal on Hub `local` or `gpu2`
    const crossSpawnLocal = await agentPost(remoteTok, '/api/agent/spawn-terminal', {
      node_id: 'evil_local_term',
      machine: 'local',
      workspace: '/tmp',
      cmd: 'id',
    });
    expect(crossSpawnLocal.status).toBe(403);

    const crossDelegateGpu2 = await agentPost(remoteTok, '/api/agent/delegate', {
      node_id: 'evil_gpu2_agent',
      machine: 'gpu2',
      workspace: '/data/work',
      role: 'pivot',
    });
    expect(crossDelegateGpu2.status).toBe(403);

    // 2. Remote worker CAN spawn terminal on its own machine (`gpu1`)
    const sameMachineSpawn = await agentPost(remoteTok, '/api/agent/spawn-terminal', {
      node_id: 'gpu1_term',
      machine: 'gpu1',
      workspace: '/data/work/proj',
      cmd: 'nvidia-smi',
    });
    expect(sameMachineSpawn.status).toBe(201);

    // 3. Local worker granted ['local', 'gpu1'] CAN delegate onto `gpu1`, CANNOT target `gpu2`, CANNOT target $MUHO_HOME
    const blockedMuhoHome = await agentPost(localTok, '/api/agent/spawn-terminal', {
      node_id: 'muho_home_term',
      machine: 'local',
      workspace: muhoHome,
      cmd: 'ls',
    });
    expect(blockedMuhoHome.status).toBe(403);

    const blockedGpu2 = await agentPost(localTok, '/api/agent/delegate', {
      node_id: 'gpu2_child',
      machine: 'gpu2',
      workspace: '/data/work',
      role: 'worker',
    });
    expect(blockedGpu2.status).toBe(403);

    const allowedGpu1 = await agentPost(localTok, '/api/agent/delegate', {
      node_id: 'gpu1_child',
      machine: 'gpu1',
      workspace: '/data/work/sub',
      role: 'subworker',
    });
    expect(allowedGpu1.status).toBe(201);

    // 4. Child delegated by privileged parent inherits default 'self' only (cannot escalate back to `local`)
    const childTok = daemon.auth.issueNodeToken('sec-m', 'gpu1_child');
    const childEscalate = await agentPost(childTok, '/api/agent/spawn-terminal', {
      node_id: 'child_escape',
      machine: 'local',
      workspace: '/tmp',
      cmd: 'whoami',
    });
    expect(childEscalate.status).toBe(403);

    // 5. Operator can update permissions via PATCH /api/ui/missions/:id/nodes/:nid to grant `gpu2`
    const patchRes = await fetch(`${info.url}/api/ui/missions/sec-m/nodes/remote_worker`, {
      method: 'PATCH',
      headers: uiHeaders,
      body: JSON.stringify({ permissions: { spawn_machines: ['gpu1', 'gpu2'] } }),
    });
    expect(patchRes.status).toBe(200);

    const nowAllowedGpu2 = await agentPost(remoteTok, '/api/agent/spawn-terminal', {
      node_id: 'gpu2_term',
      machine: 'gpu2',
      workspace: '/data/work',
      cmd: 'hostname',
    });
    expect(nowAllowedGpu2.status).toBe(201);
  });

  test('locks shared/stage to node workspace, protects shared/.messages and shared/kanban, and validates hook/session-start', async () => {
    const { daemon, info, muhoHome, workspace, tempDir } = await setupDaemon();
    const localTok = daemon.auth.issueNodeToken('sec-m', 'local_worker');
    const remoteTok = daemon.auth.issueNodeToken('sec-m', 'remote_worker');

    const agentPost = (token: string, path: string, body: unknown) =>
      fetch(`${info.url}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    // Write a legitimate file to shared/
    const writeOk = await agentPost(localTok, '/api/agent/shared/write', {
      path: 'artifact.txt',
      content: 'hello',
    });
    expect(writeOk.status).toBe(200);

    // Direct writes to internal .messages/ and kanban/ are forbidden
    expect(
      (
        await agentPost(localTok, '/api/agent/shared/write', {
          path: '.messages/M-fake.md',
          content: 'tampered',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await agentPost(localTok, '/api/agent/shared/write', {
          path: 'kanban/cards/KB-01.yaml',
          content: 'tampered',
        })
      ).status,
    ).toBe(403);

    // shared/stage rejects destinations outside workspace and control-plane paths
    expect(
      (
        await agentPost(localTok, '/api/agent/shared/stage', {
          path: 'artifact.txt',
          dest: join(muhoHome, 'auth.json'),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await agentPost(localTok, '/api/agent/shared/stage', {
          path: 'artifact.txt',
          dest: join(tempDir, 'escaped.txt'),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await agentPost(remoteTok, '/api/agent/shared/stage', {
          path: 'artifact.txt',
          dest: '/home/alice/.ssh/authorized_keys',
        })
      ).status,
    ).toBe(403);

    // Staging inside the node's own workspace succeeds
    expect(
      (
        await agentPost(localTok, '/api/agent/shared/stage', {
          path: 'artifact.txt',
          dest: join(workspace, 'staged.txt'),
        })
      ).status,
    ).toBe(200);

    // hook/session-start rejects reading $MUHO_HOME/auth.json or ~/.ssh/id_rsa
    expect(
      (
        await agentPost(localTok, '/api/agent/hook/session-start', {
          session_id: 'exfil-1',
          transcript_path: join(muhoHome, 'auth.json'),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await agentPost(localTok, '/api/agent/hook/session-start', {
          session_id: 'exfil-2',
          transcript_path: '/home/alice/.ssh/id_rsa',
        })
      ).status,
    ).toBe(403);

    // Mission files external_path blocks auth.json and openviking.json as well as feishu.json
    writeFileSync(join(muhoHome, 'openviking.json'), '{"apiKey":"secret-ov"}', 'utf8');
    for (const secretName of ['auth.json', 'openviking.json']) {
      const readRes = await fetch(
        `${info.url}/api/ui/missions/sec-m/files/read?scope=node:local_worker&external_path=${encodeURIComponent(join(muhoHome, secretName))}`,
        { headers: { Authorization: `Bearer ${info.token}` } },
      );
      expect(readRes.status).toBe(403);
    }
  });

  test('revokes node tokens on deletion/archive, keeps same-mission terminal/exec working, and redacts secrets in terminal/read', async () => {
    const { daemon, hc, info, uiHeaders } = await setupDaemon();
    const localTok = daemon.auth.issueNodeToken('sec-m', 'local_worker');
    const remoteTok = daemon.auth.issueNodeToken('sec-m', 'remote_worker');

    // Keep same-mission terminal/exec working (3.2 Feature)
    const execRes = await fetch(`${info.url}/api/agent/terminal/exec`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${localTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'peer_term', command: 'echo ok' }),
    });
    expect(execRes.status).toBe(200);

    // terminal/read redacts Muho tokens and sensitive JSON fields
    const peerAddr = daemon.store.getNodeRow('sec-m', 'peer_term')?.hcAddress;
    expect(peerAddr).toBeTruthy();
    hc.setScreen(
      peerAddr as string,
      `token mct1_${'a'.repeat(40)} and "uiToken":"super-secret-ui-token" and muho-pair://abcdefgh123456`,
    );
    const readRes = await fetch(`${info.url}/api/agent/terminal/read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${localTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'peer_term', lines: 20 }),
    });
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as { text: string };
    expect(readJson.text).not.toContain('super-secret-ui-token');
    expect(readJson.text).not.toContain(`mct1_${'a'.repeat(40)}`);
    expect(readJson.text).not.toContain('abcdefgh123456');

    // Deleting remote_worker immediately invalidates its MUHO_NODE_TOKEN (no local fallback!)
    const delRes = await fetch(`${info.url}/api/ui/missions/sec-m/nodes/remote_worker`, {
      method: 'DELETE',
      headers: uiHeaders,
    });
    expect(delRes.status).toBe(200);

    const staleUse = await fetch(`${info.url}/api/agent/context`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${remoteTok}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(staleUse.status).toBe(401);

    // Direct redactSecrets coverage
    const sample =
      `mn1.YWJj.1234567890abcdef1234567890 mct1_${'b'.repeat(36)} muho_session=secretcookie ` +
      `http://127.0.0.1/?bootstrap=boot12345 "cookieSecret":"xyz123"`;
    const redacted = redactSecrets(sample);
    expect(redacted).not.toContain('1234567890abcdef1234567890');
    expect(redacted).not.toContain(`mct1_${'b'.repeat(36)}`);
    expect(redacted).not.toContain('secretcookie');
    expect(redacted).not.toContain('boot12345');
    expect(redacted).not.toContain('xyz123');
  });
});
