import { afterEach, describe, expect, test } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HcAttachStream, HcClient, HcMachine, HcTerminal } from '@muho/hc-client';
import {
  encodePairingUri,
  isLoopbackOrTailscaleHost,
  isSecurePairingRequest,
  loadOrCreateServerIdentity,
  MuhoDaemon,
  parsePairingUri,
} from '../src/index.ts';

function createTempMuhoHome(): string {
  return mkdtempSync(join(tmpdir(), 'muho-adr0010-'));
}

function createFakeHcClient(): {
  hc: HcClient;
  attachedStreams: Array<{ closed: boolean; observe: boolean }>;
} {
  const attachedStreams: Array<{ closed: boolean; observe: boolean }> = [];
  const liveTerminal: HcTerminal = {
    address: 't1',
    machine: 'local',
    cwd: '/tmp',
    state: 'live',
    status: { state: 'idle' },
    labels: { 'muho.managed': '1', 'muho.mission': 'm1', 'muho.node': 'n1' },
  } as unknown as HcTerminal;

  const hc = {
    serverStatus: async () => ({ running: true, version: '0.1.23', pid: 100 }),
    machineList: async (): Promise<HcMachine[]> => [
      { name: 'local', state: 'connected' } as unknown as HcMachine,
    ],
    terminalList: async () => [liveTerminal],
    terminalGet: async (addr: string) => (addr === 't1' ? liveTerminal : null),
    terminalAttach: async (opts: { observe?: boolean }): Promise<HcAttachStream> => {
      const state = { closed: false, observe: Boolean(opts.observe) };
      attachedStreams.push(state);
      return {
        send: () => {},
        resize: () => {},
        focus: () => {},
        onData: () => {},
        onResize: () => {},
        onClose: () => {},
        close: () => {
          state.closed = true;
        },
      } as unknown as HcAttachStream;
    },
    eventsSubscribe: async () => ({ onEvent: () => {}, close: () => {} }),
  } as unknown as HcClient;

  return { hc, attachedStreams };
}

describe('ADR-0010: Client / Server identity, revocable tokens, pairing, headless & PTY recovery', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  test('persists canonical identity.json and parses/validates muho-pair:// URIs & secure hosts', () => {
    const home = createTempMuhoHome();
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));

    const id1 = loadOrCreateServerIdentity(home, { displayName: 'zhan-mac-mini' });
    const id2 = loadOrCreateServerIdentity(home);
    expect(id1.server_id).toStartWith('srv_');
    expect(id1.machine_id).toStartWith('m_');
    expect(id1.display_name).toBe('zhan-mac-mini');
    expect(id2).toEqual(id1);

    const uri = encodePairingUri({
      url: 'https://mac-mini.tailnet.ts.net:3721',
      code: 'a'.repeat(32),
      server_id: id1.server_id,
      display_name: id1.display_name,
    });
    expect(uri).toStartWith('muho-pair://');
    expect(parsePairingUri(uri)).toEqual({
      url: 'https://mac-mini.tailnet.ts.net:3721',
      code: 'a'.repeat(32),
      server_id: id1.server_id,
      display_name: id1.display_name,
    });

    expect(isLoopbackOrTailscaleHost('127.0.0.1')).toBe(true);
    expect(isLoopbackOrTailscaleHost('100.64.12.34')).toBe(true);
    expect(isLoopbackOrTailscaleHost('100.127.255.254')).toBe(true);
    expect(isLoopbackOrTailscaleHost('mac-mini.tail1234.ts.net')).toBe(true);
    expect(isLoopbackOrTailscaleHost('100.128.0.1')).toBe(false);
    expect(isLoopbackOrTailscaleHost('192.168.1.20')).toBe(false);

    expect(isSecurePairingRequest('https://muho.example.com/api/auth/pair')).toBe(true);
    expect(isSecurePairingRequest('http://127.0.0.1:3721/api/auth/pair')).toBe(true);
    expect(isSecurePairingRequest('http://100.100.1.2:3721/api/auth/pair')).toBe(true);
    expect(isSecurePairingRequest('http://192.168.1.20:3721/api/auth/pair')).toBe(false);
    expect(
      isSecurePairingRequest('http://192.168.1.20:3721/api/auth/pair', { allowInsecureHttp: true }),
    ).toBe(true);
    // P0-1 regression: spoofed Host=127.0.0.1 or X-Forwarded-Proto=https from LAN peerIp MUST be rejected!
    expect(
      isSecurePairingRequest('http://127.0.0.1:3721/api/auth/pair', {
        peerIp: '192.168.1.50',
        forwardedProto: 'https',
      }),
    ).toBe(false);
    // Loopback reverse proxy with X-Forwarded-Proto=https IS allowed
    expect(
      isSecurePairingRequest('http://127.0.0.1:3721/api/auth/pair', {
        peerIp: '127.0.0.1',
        forwardedProto: 'https',
      }),
    ).toBe(true);
    // Tailscale CGNAT peerIp IS allowed
    expect(
      isSecurePairingRequest('http://100.64.1.2:3721/api/auth/pair', {
        peerIp: '100.64.9.10',
      }),
    ).toBe(true);
  });

  test('enforces pairing 3-miss lockout, single-use, SHA-256 storage, CSWSH Origin check, and WS 4001 revocation', async () => {
    const home = createTempMuhoHome();
    const { hc } = createFakeHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      displayName: 'home-mac-mini',
    });
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(home, { recursive: true, force: true });
    });

    const masterAuth = { Authorization: `Bearer ${info.token}` };

    // 1. Check /api/ui/system/info exposes identity fields
    const sysRes = await fetch(`${info.url}/api/ui/system/info`, { headers: masterAuth });
    expect(sysRes.status).toBe(200);
    const sysJson = (await sysRes.json()) as Record<string, unknown>;
    expect(sysJson.serverId).toBe(daemon.identity.server_id);
    expect(sysJson.serverMachineId).toBe(daemon.identity.machine_id);
    expect(sysJson.serverDisplayName).toBe('home-mac-mini');
    expect(sysJson.headless).toBe(false);

    // 2. Create pairing code & verify 3 wrong guesses permanently lock it out
    const pairInitRes = await fetch(`${info.url}/api/ui/server/pair`, {
      method: 'POST',
      headers: { ...masterAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(pairInitRes.status).toBe(200);
    const pairInit = (await pairInitRes.json()) as { code: string; pairing_uri: string };
    expect(pairInit.code.length).toBeGreaterThanOrEqual(24);
    expect(pairInit.pairing_uri).toStartWith('muho-pair://');

    for (let i = 0; i < 3; i++) {
      const bad = await fetch(`${info.url}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'wrong-code-attempt', client_name: 'attacker' }),
      });
      expect(bad.status).toBe(401);
    }
    // Now even the real code must be locked out!
    const lockedRes = await fetch(`${info.url}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairInit.code, client_name: 'late-client' }),
    });
    expect(lockedRes.status).toBe(401);

    // 3. Issue fresh pairing code, exchange once, verify replay rejected
    const pairInit2 = (await (
      await fetch(`${info.url}/api/ui/server/pair`, {
        method: 'POST',
        headers: { ...masterAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { code: string };

    const exchangeRes = await fetch(`${info.url}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: pairInit2.code,
        client_name: 'Out-Laptop',
        client_machine_id: 'm_laptop_01',
      }),
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = (await exchangeRes.json()) as {
      token_id: string;
      client_token: string;
      identity: { server_id: string };
    };
    expect(exchanged.client_token).toStartWith('mct1_');
    expect(exchanged.identity.server_id).toBe(daemon.identity.server_id);

    // Replay must fail
    const replayRes = await fetch(`${info.url}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairInit2.code, client_name: 'Replay' }),
    });
    expect(replayRes.status).toBe(401);

    // Verify raw token is NOT stored in SQLite (only SHA-256 hash)
    const dbRow = daemon.dbHandle.sqlite
      .query('SELECT token_hash FROM client_tokens WHERE id = ?')
      .get(exchanged.token_id) as { token_hash: string };
    expect(dbRow.token_hash).not.toBe(exchanged.client_token);
    expect(dbRow.token_hash.length).toBe(64);

    // 4. Client token works without Origin (LoopbackProxy/CLI), but evil Origin is STILL blocked (CSWSH)
    const okRes = await fetch(`${info.url}/api/ui/server/identity`, {
      headers: { Authorization: `Bearer ${exchanged.client_token}` },
    });
    expect(okRes.status).toBe(200);

    const evilRes = await fetch(`${info.url}/api/ui/server/identity`, {
      headers: {
        Authorization: `Bearer ${exchanged.client_token}`,
        Origin: 'https://evil.example.com',
      },
    });
    expect(evilRes.status).toBe(403);

    // 5. Connect WS using client_token, then revoke -> WS must immediately close with code 4001!
    const wsUrl = `${info.url.replace('http://', 'ws://')}/ws/system/events`;
    const wsClosed = new Promise<{ code: number; reason: string }>((resolveClose) => {
      const ws = new WebSocket(wsUrl, {
        headers: { Authorization: `Bearer ${exchanged.client_token}` },
      } as unknown as string[]);
      ws.addEventListener('open', async () => {
        const delRes = await fetch(`${info.url}/api/ui/server/tokens/${exchanged.token_id}`, {
          method: 'DELETE',
          headers: masterAuth,
        });
        expect(delRes.status).toBe(200);
      });
      ws.addEventListener('close', (ev) => {
        resolveClose({ code: ev.code, reason: ev.reason });
      });
    });

    const closeEvt = await wsClosed;
    expect(closeEvt.code).toBe(4001);
    expect(closeEvt.reason).toBe('token_revoked');

    // Subsequent HTTP call with revoked token must return 401
    const afterRevoke = await fetch(`${info.url}/api/ui/server/identity`, {
      headers: { Authorization: `Bearer ${exchanged.client_token}` },
    });
    expect(afterRevoke.status).toBe(401);
  });

  test('enforces --headless restrictions and safe 0.0.0.0 bind guard', async () => {
    const home = createTempMuhoHome();
    const { hc } = createFakeHcClient();
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));

    // 0.0.0.0 without allowInsecureBind must throw
    const unsafeDaemon = new MuhoDaemon({
      muhoHome: home,
      host: '0.0.0.0',
      hc,
      enableBackgroundLoops: false,
    });
    await expect(unsafeDaemon.start(0)).rejects.toThrow(/0\.0\.0\.0/);
    await unsafeDaemon.stop();

    // Headless + allowInsecureBind writes 127.0.0.1 in daemon.json.url & disables clipboard/open/osascript
    const home2 = createTempMuhoHome();
    const headlessDaemon = new MuhoDaemon({
      muhoHome: home2,
      host: '0.0.0.0',
      allowInsecureBind: true,
      headless: true,
      publicHubUrl: 'https://srv.tailnet.ts.net:3721',
      hc,
      enableBackgroundLoops: false,
    });
    const info = await headlessDaemon.start(0);
    cleanups.push(async () => {
      await headlessDaemon.stop();
      rmSync(home2, { recursive: true, force: true });
    });

    expect(info.url).toBe(`http://127.0.0.1:${info.port}`);
    expect(info.publicUrl).toBe('https://srv.tailnet.ts.net:3721');
    const diskDaemonJson = JSON.parse(readFileSync(join(home2, 'daemon.json'), 'utf8')) as {
      url: string;
      publicUrl?: string;
    };
    expect(diskDaemonJson.url).toBe(`http://127.0.0.1:${info.port}`);
    expect(headlessDaemon.notifications.provider).toBe('unsupported');

    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };
    const clipRes = await fetch(`${info.url}/api/ui/clipboard`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(clipRes.status).toBe(400);
    expect(((await clipRes.json()) as { error: { kind: string } }).error.kind).toBe(
      'headless_mode',
    );

    const openRes = await fetch(`${info.url}/api/ui/open`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ target: 'https://example.com' }),
    });
    expect(openRes.status).toBe(400);
    expect(((await openRes.json()) as { error: { kind: string } }).error.kind).toBe(
      'headless_mode',
    );
  });

  test('same window_id PTY reconnect inherits interactive control while distinct window_id falls back to observe', async () => {
    const home = createTempMuhoHome();
    const { hc } = createFakeHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
      rmSync(home, { recursive: true, force: true });
    });

    // Seed Mission + Node referencing live terminal t1
    daemon.store.createMission({
      version: 1,
      mission: { id: 'm1', name: 'Test Mission', background: 'bg', knowledge: [] },
      shared: { dir: 'shared' },
      nodes: [
        {
          id: 'n1',
          parent: null,
          description: 'node',
          hc: { machine: 'local', space: 'm1', tag: 'n1', address: 't1' },
          workspace: { path: '/tmp', isolation: 'none' },
          agent: null,
          node_role: 'normal',
          lifecycle: 'normal',
          ownership: 'managed',
        },
      ],
    });
    daemon.store.patchNodeRuntime('m1', 'n1', { address: 't1', reconcileState: 'synced' });

    type Attachment = { observe: boolean; cols: number; rows: number };
    const connectPty = (windowId: string, observe = false, cols = 129, rows = 33) =>
      new Promise<{
        ws: WebSocket;
        attached: Attachment;
        closed: Promise<{ code: number; reason: string }>;
      }>((resolveConn, rejectConn) => {
        const ws = new WebSocket(
          `${info.url.replace('http://', 'ws://')}/ws/nodes/n1/terminal?mission=m1&cols=${cols}&rows=${rows}&observe=${observe ? 'true' : 'false'}&window_id=${encodeURIComponent(windowId)}`,
          { headers: { Authorization: `Bearer ${info.token}` } } as unknown as string[],
        );
        let closeResolve!: (v: { code: number; reason: string }) => void;
        const closed = new Promise<{ code: number; reason: string }>((r) => {
          closeResolve = r;
        });
        ws.addEventListener('close', (ev) => closeResolve({ code: ev.code, reason: ev.reason }));
        ws.addEventListener('error', (err) => rejectConn(err));
        ws.addEventListener('message', (ev) => {
          if (typeof ev.data === 'string') {
            const msg = JSON.parse(ev.data) as Attachment & { type: string };
            if (msg.type === 'attached') {
              resolveConn({ ws, attached: msg, closed });
            }
          }
        });
      });

    // 1. Window A acquires interactive control
    const winA1 = await connectPty('win-laptop-main');
    expect(winA1.attached.observe).toBe(false);

    // 1b. P1-1 regression: read-only observer with SAME window_id must NOT evict winA1!
    const winAObs = await connectPty('win-laptop-main', true);
    expect(winAObs.attached.observe).toBe(true);
    expect(winA1.ws.readyState).toBe(WebSocket.OPEN);
    winAObs.ws.close();

    // 2. Different Window B falls back to observe: true
    const winB = await connectPty('win-home-mini', false, 51, 21);
    expect(winB.attached).toMatchObject({ observe: true, cols: 129, rows: 33 });

    // 3. Same Window A reconnects (simulating half-open tunnel sleep/wake) -> supersedes stale winA1 and inherits observe: false!
    const winA2 = await connectPty('win-laptop-main');
    expect(winA2.attached.observe).toBe(false);
    const staleClose = await winA1.closed;
    expect(staleClose.code).toBe(4002);
    expect(staleClose.reason).toBe('superseded_by_reconnect');

    // The new controller owns the grid, including on the demoted client's replay.
    const nextAttachment = (ws: WebSocket) =>
      new Promise<Attachment>((resolve) => {
        function receive(ev: MessageEvent) {
          if (typeof ev.data !== 'string') return;
          const msg = JSON.parse(ev.data) as Attachment & { type: string };
          if (msg.type !== 'attached') return;
          ws.removeEventListener('message', receive);
          resolve(msg);
        }
        ws.addEventListener('message', receive);
      });
    const demoted = nextAttachment(winA2.ws);
    const promoted = nextAttachment(winB.ws);
    winB.ws.send(JSON.stringify({ type: 'takeover', cols: 51, rows: 21 }));
    expect(await promoted).toMatchObject({ observe: false, cols: 51, rows: 21 });
    expect(await demoted).toMatchObject({ observe: true, cols: 51, rows: 21 });
    winA2.ws.send(JSON.stringify({ type: 'resize', cols: 180, rows: 60 }));
    const winC = await connectPty('win-third', false, 95, 30);
    expect(winC.attached).toMatchObject({ observe: true, cols: 51, rows: 21 });
    winC.ws.close();

    winB.ws.close();
    winA2.ws.close();
  });

  test('GET /?bootstrap=<code> under HTTPS sets Secure revocable client_token cookie instead of master uiToken', async () => {
    // Also verify loopback proxy reporting plaintext HTTP is not treated as direct loopback for pairing
    expect(
      isSecurePairingRequest('http://127.0.0.1:3721/api/auth/pair', {
        peerIp: '127.0.0.1',
        forwardedProto: 'http',
      }),
    ).toBe(false);
    expect(
      isSecurePairingRequest('http://127.0.0.1:3721/api/auth/pair', {
        peerIp: '127.0.0.1',
        forwardedProto: 'https',
      }),
    ).toBe(true);

    const muhoHome = createTempMuhoHome();
    cleanups.push(() => rmSync(muhoHome, { recursive: true, force: true }));
    const { hc } = createFakeHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      displayName: 'https-proxy-server',
    });
    const info = await daemon.start(0);
    cleanups.push(async () => {
      await daemon.stop();
    });

    const res = await fetch(`${info.url}/?bootstrap=${encodeURIComponent(info.bootstrapCode)}`, {
      redirect: 'manual',
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    expect(res.status).toBe(302);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('muho_session=mct1_');
    expect(setCookie).not.toContain(info.token);

    // Cookie authenticates normally until revoked
    const cookiePair = setCookie.split(';')[0] ?? '';
    const authed = await fetch(`${info.url}/api/ui/server/identity`, {
      headers: { Cookie: cookiePair },
    });
    expect(authed.status).toBe(200);

    // Revoking the Browser Session token immediately invalidates the cookie
    const listRes = await fetch(`${info.url}/api/ui/server/tokens`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const listBody = (await listRes.json()) as {
      tokens: Array<{ id: string; name: string; active: boolean }>;
    };
    const browserTok = listBody.tokens.find((t) => t.name === 'Browser Session' && t.active);
    expect(browserTok).toBeTruthy();

    const revokeRes = await fetch(`${info.url}/api/ui/server/tokens/${browserTok?.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${info.token}` },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await fetch(`${info.url}/api/ui/server/identity`, {
      headers: { Cookie: cookiePair },
    });
    expect(afterRevoke.status).toBe(401);
  });

  test('ensureLocalCliBin atomically replaces symlinks without ever overwriting symlink target binaries', async () => {
    const muhoHome = createTempMuhoHome();
    const fakeBundleDir = createTempMuhoHome();
    cleanups.push(() => rmSync(muhoHome, { recursive: true, force: true }));
    cleanups.push(() => rmSync(fakeBundleDir, { recursive: true, force: true }));

    const fakeSidecar = join(fakeBundleDir, 'muho-daemon');
    writeFileSync(fakeSidecar, 'ORIGINAL_SIDECAR_BINARY_BYTES', 'utf8');
    mkdirSync(join(muhoHome, 'bin'), { recursive: true });
    const shimPath = join(muhoHome, 'bin', 'muho');
    symlinkSync(fakeSidecar, shimPath);

    const { hc } = createFakeHcClient();
    const daemon = new MuhoDaemon({ muhoHome, hc });
    daemon.ensureLocalCliBin();

    // Target binary MUST remain completely untouched
    expect(readFileSync(fakeSidecar, 'utf8')).toBe('ORIGINAL_SIDECAR_BINARY_BYTES');
    // Shim itself is now a regular executable script, no longer a symlink
    expect(lstatSync(shimPath).isSymbolicLink()).toBe(false);
    expect(readFileSync(shimPath, 'utf8')).toContain('#!/bin/sh');
  });
});
