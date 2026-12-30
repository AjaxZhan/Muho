import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { DaemonAuthManager, isSecurePairingRequest } from '../src/daemon/auth.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';

describe('Daemon auth, SuperAgent token scoping, pairing, and WS security hardening', () => {
  const dirs: string[] = [];
  const daemons: MuhoDaemon[] = [];

  function makeTmp(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (daemons.length > 0) {
      await daemons.pop()?.stop();
    }
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SuperAgent msa1_* token enforces role cryptographically regardless of X-Muho-Actor header', async () => {
    const home = makeTmp('muho-sa-scope-');
    const ws = makeTmp('muho-sa-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);

    const saToken = daemon.auth.secrets.superagentToken;
    expect(saToken.startsWith('msa1_')).toBe(true);
    expect(saToken).not.toBe(info.token);

    const devTerm = await hc.terminalRun({ cwd: ws });
    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'sec-m', name: 'Sec Mission' },
        nodes: [
          {
            id: 'dev',
            parent: null,
            hc: { machine: 'local', space: 'sec-m', tag: 'dev', address: devTerm.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
        ],
      }),
    );

    // 1) SuperAgent token OMITTING X-Muho-Actor still cannot post user messages or touch OpenViking or mint tokens
    const saNoHeader = {
      Authorization: `Bearer ${saToken}`,
      'Content-Type': 'application/json',
    };
    const msgRes = await fetch(`${info.url}/api/ui/superagent/messages`, {
      method: 'POST',
      headers: saNoHeader,
      body: JSON.stringify({ text: 'forged user prompt' }),
    });
    expect(msgRes.status).toBe(403);

    const ovPutRes = await fetch(`${info.url}/api/ui/superagent/openviking`, {
      method: 'PUT',
      headers: saNoHeader,
      body: JSON.stringify({ enabled: true, endpoint: 'http://127.0.0.1:1933', missions: ['sec-m'] }),
    });
    expect(ovPutRes.status).toBe(403);
    for (const prefix of ['/api', '/api/ui']) {
      expect((await fetch(info.url + prefix + '/superagent/openviking/tools', {
        method: 'POST', headers: saNoHeader,
        body: JSON.stringify({ action: 'install', machine: 'local', target: 'cli' }),
      })).status).toBe(403);
      expect((await fetch(info.url + prefix + '/superagent/openviking/locations?mission=sec-m', {
        headers: saNoHeader,
      })).status).toBe(403);
    }

    const mintRes = await fetch(`${info.url}/api/ui/server/tokens`, {
      method: 'POST',
      headers: saNoHeader,
      body: JSON.stringify({ name: 'escalated' }),
    });
    expect(mintRes.status).toBe(403);

    const pairCreateRes = await fetch(`${info.url}/api/ui/server/pair`, {
      method: 'POST',
      headers: saNoHeader,
      body: JSON.stringify({}),
    });
    expect(pairCreateRes.status).toBe(403);

    const resumeRes = await fetch(`${info.url}/api/ui/superagent/resume`, {
      method: 'POST',
      headers: saNoHeader,
      body: JSON.stringify({}),
    });
    expect(resumeRes.status).toBe(403);

    // 2) SuperAgent token cannot bypass pause gate by omitting X-Muho-Actor
    await fetch(`${info.url}/api/ui/superagent/stop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(daemon.superagent.paused).toBe(true);
    const pausedSend = await fetch(`${info.url}/api/ui/missions/sec-m/nodes/dev/send`, {
      method: 'POST',
      headers: saNoHeader,
      body: JSON.stringify({ content: 'bypass attempt' }),
    });
    expect(pausedSend.status).toBe(409);

    // 3) Human operator token cannot forge Router-only task actions by setting X-Muho-Actor
    const spoofTask = await fetch(`${info.url}/api/ui/superagent/tasks/route`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.token}`,
        'X-Muho-Actor': 'operator:superagent',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(spoofTask.status).toBe(403);

    // 4) Human operator cannot spoof `system:watchdog` or `operator:superagent` in /send `from`
    const sendSpoof = await fetch(`${info.url}/api/ui/missions/sec-m/nodes/dev/send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'hello', from: 'system:watchdog' }),
    });
    expect(sendSpoof.status).toBe(202);
    const msgs = daemon.delivery.listMessages('sec-m', 20);
    expect(msgs[0]?.fromNode).toBe('user:web');
  });

  test('auth.json refuses to silently overwrite corrupted credentials and replaces stale port origins', async () => {
    const badHome = makeTmp('muho-corrupt-auth-');
    const authPath = join(badHome, 'auth.json');
    writeFileSync(authPath, '{corrupted json', 'utf8');
    expect(() => new DaemonAuthManager({ muhoHome: badHome, port: 3721 })).toThrow(
      /Refusing to overwrite corrupted/,
    );
    expect(readFileSync(authPath, 'utf8')).toBe('{corrupted json');

    const home = makeTmp('muho-port-origin-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    expect(info.port).not.toBe(3721);
    expect(daemon.auth.allowedOrigins.has(`http://127.0.0.1:${info.port}`)).toBe(true);
    expect(daemon.auth.allowedOrigins.has('http://127.0.0.1:3721')).toBe(false);
  });

  test('pairing enforces proxy fail-closed, body size cap, rightmost X-Forwarded-For, and security headers', async () => {
    expect(
      isSecurePairingRequest('http://127.0.0.1:3721/api/auth/pair', {
        peerIp: '127.0.0.1',
        hasForwardedFor: true,
        forwardedProto: null,
      }),
    ).toBe(false);

    const home = makeTmp('muho-pair-sec-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);

    // Oversized auth body rejected with 413 + security headers present
    const hugeRes = await fetch(`${info.url}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'x'.repeat(10_000) }),
    });
    expect(hugeRes.status).toBe(413);
    expect(hugeRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(hugeRes.headers.get('x-frame-options')).toBe('DENY');
    expect(hugeRes.headers.get('cache-control')).toBe('no-store');

    // Proxied request without X-Forwarded-Proto=https fails closed with 403
    const proxyNoProto = await fetch(`${info.url}/api/auth/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.10',
      },
      body: JSON.stringify({ code: 'bad' }),
    });
    expect(proxyNoProto.status).toBe(403);

    // Spoofing leftmost X-Forwarded-For cannot evade per-IP rate limit when rightmost hop is constant
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${info.url}/api/auth/pair`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `198.51.100.${i}, 203.0.113.77`,
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ code: `wrong-${i}` }),
      });
      expect(r.status).toBe(401);
    }
    const rateLimited = await fetch(`${info.url}/api/auth/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.99, 203.0.113.77',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({ code: 'wrong-11' }),
    });
    expect(rateLimited.status).toBe(429);
  });

  test('/api/agent/ask-human enforces per-node rate limiting', async () => {
    const home = makeTmp('muho-ask-rate-');
    const ws = makeTmp('muho-ask-ws-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'rate-m', name: 'Rate' },
        nodes: [
          {
            id: 'worker',
            parent: null,
            hc: { machine: 'local', space: 'rate-m', tag: 'worker' },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
        ],
      }),
    );
    const tok = daemon.auth.issueNodeToken('rate-m', 'worker', 1);
    for (let i = 0; i < 12; i++) {
      const res = await fetch(`${info.url}/api/agent/ask-human`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `Q ${i}` }),
      });
      expect(res.status).toBe(201);
    }
    const blocked = await fetch(`${info.url}/api/agent/ask-human`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Q 13' }),
    });
    expect(blocked.status).toBe(429);
  });

  test('WebSocket upgrade rejects SuperAgent token on /ws/ports/tunnel and rejects raw path traversal', async () => {
    const home = makeTmp('muho-ws-sec-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);

    const saPortRes = await fetch(`${info.url}/ws/ports/tunnel?machine=local&port=8080`, {
      headers: { Authorization: `Bearer ${daemon.auth.secrets.superagentToken}` },
    });
    expect(saPortRes.status).toBe(403);

    const traversalRes = await fetch(`${info.url}/ws/missions/a%2e%2e/events`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(traversalRes.status).toBe(400);
  });
});
