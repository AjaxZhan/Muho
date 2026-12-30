import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../src/index.ts';

async function startTestDaemon() {
  const muhoHome = mkdtempSync(join(tmpdir(), 'muho-daemon-'));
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
    async cleanup() {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    },
  };
}

describe('@muho/core MuhoDaemon HTTP/WS & Security', () => {
  test('enforces one-time bootstrap Cookie, CSWSH Origin block, and strict Node-token isolation', async () => {
    const env = await startTestDaemon();
    try {
      const base = env.info.url;

      // 1) Unauthenticated requests (including /api/health and /api/auth/me) rejected
      const unauth = await fetch(`${base}/api/ui/missions`);
      expect(unauth.status).toBe(401);
      expect((await fetch(`${base}/api/health`)).status).toBe(401);
      expect((await fetch(`${base}/api/auth/me`)).status).toBe(401);

      // Verify 0600 permissions on auth.json and daemon.json
      const { statSync } = await import('node:fs');
      expect(statSync(join(env.muhoHome, 'auth.json')).mode & 0o777).toBe(0o600);
      expect(statSync(join(env.muhoHome, 'daemon.json')).mode & 0o777).toBe(0o600);

      // 2) One-time bootstrap code exchanges for HttpOnly; SameSite=Strict Cookie (cannot be reused!)
      const boot = await fetch(`${base}/api/auth/bootstrap?code=${env.info.bootstrapCode}`);
      expect(boot.status).toBe(200);
      const setCookie = boot.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('muho_session=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');
      const cookiePair = setCookie.split(';')[0];

      const reuse = await fetch(`${base}/api/auth/bootstrap?code=${env.info.bootstrapCode}`);
      expect(reuse.status).toBe(401);

      // 3) Valid Cookie works on allowed Origin
      const okWithCookie = await fetch(`${base}/api/ui/missions`, {
        headers: { Cookie: cookiePair, Origin: base },
      });
      expect(okWithCookie.status).toBe(200);

      // 4) Evil cross-origin request blocked (403) even with valid Cookie
      const evilOrigin = await fetch(`${base}/api/ui/missions`, {
        headers: { Cookie: cookiePair, Origin: 'https://evil.attacker.example' },
      });
      expect(evilOrigin.status).toBe(403);

      // 5) Evil Origin blocked on WebSocket upgrade (CSWSH protection)
      const evilWs = await fetch(`${base}/ws/missions/icse27/events`, {
        headers: {
          Cookie: cookiePair,
          Origin: 'https://evil.attacker.example',
          Upgrade: 'websocket',
          Connection: 'Upgrade',
        },
      });
      expect(evilWs.status).toBe(403);

      // 6) Managed Node token works on /api/agent/* and is FORBIDDEN on /api/ui/*
      const nodeToken = env.daemon.auth.issueNodeToken('icse27', 'writer');
      const nodeHitsUi = await fetch(`${base}/api/ui/missions`, {
        headers: { Authorization: `Bearer ${nodeToken}` },
      });
      expect(nodeHitsUi.status).toBe(403);
    } finally {
      await env.cleanup();
    }
  });

  test('runs Mission lifecycle, Reconcile, Kanban 409 lock, Agent endpoints, and live WS event + PTY takeover', async () => {
    const env = await startTestDaemon();
    try {
      const base = env.info.url;
      const authHeaders = {
        Authorization: `Bearer ${env.info.token}`,
        'Content-Type': 'application/json',
      };

      // Create mission with 2 nodes
      const createRes = await fetch(`${base}/api/ui/missions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'icse27', name: 'ICSE 2027', background: 'Rebuttal' },
            nodes: [
              {
                id: 'writer',
                parent: null,
                hc: { machine: 'local', space: 'icse27', tag: 'writing', address: null },
                workspace: { path: '/tmp', isolation: 'none' },
                agent: { client: 'codex', session_id: null, role: 'writer' },
              },
              {
                id: 'exp_manager',
                parent: null,
                hc: { machine: 'local', space: 'icse27', tag: 'exp', address: null },
                workspace: { path: '/tmp', isolation: 'none' },
                agent: { client: 'codex', session_id: null, role: 'exp-lead' },
              },
            ],
            shared: { dir: 'shared' },
          },
        }),
      });
      expect(createRes.status).toBe(201);

      // Reconcile apply spawns both nodes
      const recRes = await fetch(`${base}/api/ui/missions/icse27/reconcile?dry_run=false`, {
        method: 'POST',
        headers: authHeaders,
      });
      expect(recRes.status).toBe(200);
      const recData = (await recRes.json()) as { applied: Array<{ nodeId: string }> };
      expect(recData.applied.map((a) => a.nodeId)).toEqual(['writer', 'exp_manager']);

      // Connect mission events WebSocket and verify real-time broadcast on Kanban mutation
      const wsUrl = `${base.replace('http://', 'ws://')}/ws/missions/icse27/events`;
      const receivedWs: Array<{ type: string }> = [];
      const ws = new WebSocket(wsUrl, {
        headers: { Authorization: `Bearer ${env.info.token}`, Origin: base },
      } as unknown as string[]);

      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('WS open failed'));
      });
      ws.onmessage = (ev) => {
        receivedWs.push(JSON.parse(String(ev.data)) as { type: string });
      };

      // Agent node creates Kanban card & sends ask-human
      const expToken = env.daemon.auth.issueNodeToken('icse27', 'exp_manager');
      const cardRes = await fetch(`${base}/api/agent/kanban/upsert`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${expToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'R2 Ablation', priority: 'P0', status: 'running' }),
      });
      expect(cardRes.status).toBe(200);
      const cardJson = (await cardRes.json()) as {
        card: { id: string; version: number };
        _state: { mission: string; node: string };
      };
      expect(cardJson.card.id).toBe('KB-01');
      expect(cardJson._state.mission).toBe('icse27');
      expect(cardJson._state.node).toBe('exp_manager');

      // Stale optimistic version returns 409 Conflict
      const conflictRes = await fetch(`${base}/api/agent/kanban/upsert`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${expToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'KB-01', status: 'done', version: 99 }),
      });
      expect(conflictRes.status).toBe(409);

      // Wait briefly for WS event broadcast
      await Bun.sleep(40);
      expect(receivedWs.some((e) => e.type === 'kanban.updated')).toBe(true);
      ws.close();

      // Terminal WS attaches in observe: true by default and supports exclusive takeover
      const termWsUrl = `${base.replace('http://', 'ws://')}/ws/nodes/writer/terminal?mission=icse27&cols=120&rows=40`;
      const termMsgs: Array<Record<string, unknown>> = [];
      const termWs = new WebSocket(termWsUrl, {
        headers: { Authorization: `Bearer ${env.info.token}`, Origin: base },
      } as unknown as string[]);

      await new Promise<void>((resolve) => {
        termWs.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            const parsed = JSON.parse(ev.data) as Record<string, unknown>;
            termMsgs.push(parsed);
            if (parsed.type === 'attached') resolve();
          }
        };
      });
      expect(termMsgs.find((m) => m.type === 'attached')?.observe).toBe(true);

      // Take over control -> mode transitions to observe: false
      await new Promise<void>((resolve) => {
        termWs.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            const parsed = JSON.parse(ev.data) as Record<string, unknown>;
            termMsgs.push(parsed);
            if (parsed.type === 'mode' && parsed.observe === false) resolve();
          }
        };
        termWs.send(JSON.stringify({ type: 'takeover' }));
      });
      expect(termMsgs.some((m) => m.type === 'mode' && m.observe === false)).toBe(true);
      termWs.binaryType = 'arraybuffer';
      const redraw = new TextEncoder().encode('\x1b_Gi=1,f=100;' + 'abcd'.repeat(4096) + '\x1b\\');
      const echoed = await new Promise<Uint8Array>((resolve) => {
        termWs.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) resolve(new Uint8Array(event.data));
        };
        termWs.send(redraw);
      });
      expect(echoed).toEqual(redraw);
      termWs.close();
    } finally {
      await env.cleanup();
    }
  });

  test('manages Global Operator multi-sessions in true Operator mode (no MUHO_NODE_TOKEN) with live WS PTY', async () => {
    const env = await startTestDaemon();
    try {
      const base = env.info.url;
      const headers = {
        Authorization: `Bearer ${env.info.token}`,
        'Content-Type': 'application/json',
      };

      const runCalls: Array<{
        argv?: string[];
        env?: Record<string, string>;
        labels?: Record<string, string>;
      }> = [];
      const origRun = env.hc.terminalRun.bind(env.hc);
      env.hc.terminalRun = async (params) => {
        runCalls.push({ argv: params.argv, env: params.env, labels: params.labels });
        return origRun(params);
      };

      // 0. Save Operator defaults via unified Settings API & verify POST /api/ui/operators inherits them
      const putOpDef = await fetch(`${base}/api/ui/operators/defaults`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ client: 'kimi', model: 'kimi-k2.5', effort: 'high' }),
      });
      expect(putOpDef.status).toBe(200);
      const getOpDef = (await (await fetch(`${base}/api/ui/operators/defaults`, { headers })).json()) as {
        defaults: { client: string; model?: string; effort?: string };
      };
      expect(getOpDef.defaults).toEqual({ client: 'kimi', model: 'kimi-k2.5', effort: 'high' });

      // 1. Create two parallel Operator sessions (codex + agy)
      const create1 = await fetch(`${base}/api/ui/operators`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ client: 'codex', title: '主总控' }),
      });
      expect(create1.status).toBe(201);
      const { operator: op1 } = (await create1.json()) as {
        operator: { id: string; title: string; client: string; hcAddress: string; cwd: string };
      };
      expect(op1.title).toBe('主总控');
      expect(op1.client).toBe('codex');
      expect(op1.hcAddress).toBeTruthy();
      expect(op1.cwd).toBe(env.muhoHome);

      // Verify hc terminal launch params: Operator mode omits MUHO_NODE_TOKEN and sets MUHO_HOME + muho.role=operator
      const runParams = runCalls.find((c) => c.labels?.['muho.operator_id'] === op1.id);
      expect(runParams).toBeTruthy();
      expect(runParams!.labels?.['muho.role']).toBe('operator');
      expect(runParams!.labels?.['muho.mission']).toBeUndefined();
      expect(runParams!.env?.MUHO_NODE_TOKEN).toBeUndefined();
      expect(runParams!.env?.MUHO_HOME).toBe(env.muhoHome);
      expect(runParams!.argv).toContain('--yolo');

      const create2 = await fetch(`${base}/api/ui/operators`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ client: 'agy', model: 'gemini-3-pro' }),
      });
      expect(create2.status).toBe(201);
      const { operator: op2 } = (await create2.json()) as {
        operator: { id: string; client: string; model: string | null };
      };
      expect(op2.client).toBe('agy');
      expect(op2.model).toBe('gemini-3-pro');

      // 2. List reconciles both live sessions
      const listRes = await fetch(`${base}/api/ui/operators`, { headers });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as {
        operators: Array<{ id: string; hcStatus: string }>;
        muhoHome: string;
      };
      expect(listed.operators.length).toBe(2);
      expect(listed.operators.every((o) => o.hcStatus === 'idle')).toBe(true);

      // 3. Attach live WebSocket to Operator PTY
      const opWsUrl = `${base.replace('http://', 'ws://')}/ws/operators/${encodeURIComponent(op1.id)}/terminal?cols=100&rows=30&observe=false`;
      const opWs = new WebSocket(opWsUrl, {
        headers: { Authorization: `Bearer ${env.info.token}`, Origin: base },
      } as unknown as string[]);
      const attached = await new Promise<Record<string, unknown>>((resolve) => {
        opWs.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            const parsed = JSON.parse(ev.data) as Record<string, unknown>;
            if (parsed.type === 'attached') resolve(parsed);
          }
        };
      });
      expect(attached.terminal).toBe(op1.hcAddress);
      expect(attached.observe).toBe(false);
      opWs.close();

      // 4. Switch Harness on op1 -> auto-restarts with new PTY address
      const patchRes = await fetch(`${base}/api/ui/operators/${encodeURIComponent(op1.id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ client: 'claude', model: 'claude-sonnet-4-6', effort: 'high' }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        operator: { client: string; hcAddress: string; model: string | null; effort: string | null };
        restarted: boolean;
      };
      expect(patched.restarted).toBe(true);
      expect(patched.operator.client).toBe('claude');
      expect(patched.operator.hcAddress).not.toBe(op1.hcAddress);

      // 5. Send text into live operator terminal
      const sendRes = await fetch(`${base}/api/ui/operators/${encodeURIComponent(op1.id)}/send`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: 'muho mission ls' }),
      });
      expect(sendRes.status).toBe(200);

      // 6. Delete operator kills PTY & removes row
      const delRes = await fetch(`${base}/api/ui/operators/${encodeURIComponent(op1.id)}`, {
        method: 'DELETE',
        headers,
      });
      expect(delRes.status).toBe(200);
      const afterList = (await (await fetch(`${base}/api/ui/operators`, { headers })).json()) as {
        operators: Array<{ id: string }>;
      };
      expect(afterList.operators.map((o) => o.id)).toEqual([op2.id]);
    } finally {
      await env.cleanup();
    }
  });

  test('GET /api/ui/fs/image serves valid PNG files and rejects non-images, and PUT /api/ui/display accepts cell metrics', async () => {
    const env = await startTestDaemon();
    try {
      const base = `http://127.0.0.1:${env.info.port}`;
      const headers = {
        Authorization: `Bearer ${env.info.token}`,
        'Content-Type': 'application/json',
      };

      const pngPath = join(env.muhoHome, 'thumb.png');
      const txtPath = join(env.muhoHome, 'notes.txt');
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      );
      writeFileSync(pngPath, pngBytes);
      writeFileSync(txtPath, 'not an image');

      const okRes = await fetch(
        `${base}/api/ui/fs/image?machine=local&path=${encodeURIComponent(pngPath)}`,
        { headers: { Authorization: `Bearer ${env.info.token}` } },
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('content-type')).toBe('image/png');
      const returnedBytes = new Uint8Array(await okRes.arrayBuffer());
      expect(Buffer.from(returnedBytes).equals(pngBytes)).toBe(true);

      const badMimeRes = await fetch(
        `${base}/api/ui/fs/image?machine=local&path=${encodeURIComponent(txtPath)}`,
        { headers: { Authorization: `Bearer ${env.info.token}` } },
      );
      expect(badMimeRes.status).toBe(415);

      const relRes = await fetch(`${base}/api/ui/fs/image?machine=local&path=relative.png`, {
        headers: { Authorization: `Bearer ${env.info.token}` },
      });
      expect(relRes.status).toBe(400);

      const displayRes = await fetch(`${base}/api/ui/display`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ fg: '#111111', bg: '#ffffff', cell: [16, 36] }),
      });
      expect(displayRes.status).toBe(200);
      const displayBody = (await displayRes.json()) as {
        display: { fg: string; bg: string; cell?: [number, number] };
      };
      expect(displayBody.display.cell).toEqual([16, 36]);
    } finally {
      await env.cleanup();
    }
  });
});
