import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  conservativeMerge3Way,
  inspectExistingOlcliCredentials,
  normalizeOverleafInstanceUrl,
  normalizeOverleafProjectUrl,
  OverleafAdapter,
  OverleafCredentialStore,
  type OverleafRunningBrowser,
  type OverleafStartBrowser,
  type OverleafWriteReconcileDecision,
  probeOverleafRuntime,
  reconcileUnknownWriteOutcome,
  redactOverleafSecrets,
  redactSecrets,
} from '../src/index.ts';

const PROJECT_ID = '507f1f77bcf86cd799439011';
const ROOT_FOLDER_ID = '507f1f77bcf86cd799439010';
const DOC_ID = '507f1f77bcf86cd799439012';
const INITIAL_TEX =
  '\\documentclass{article}\n\\begin{document}\nIntro\n\nMethods\n\nResult A\n\\end{document}\n';
const MOCK_PDF = Buffer.from('%PDF-1.4\n%muho-overleaf-mock\n%%EOF\n', 'utf8');
const MOCK_ZIP = Buffer.from('PK\x03\x04mock-zip-payload', 'utf8');
const FIXTURE_COOKIE = 'fixture-secret-session-cookie-9876543210';

type MockServerMode =
  | 'valid'
  | 'valid_empty'
  | 'expired'
  | '401'
  | '403'
  | 'project_403'
  | 'project_404'
  | 'project_readonly'
  | 'project_review_only'
  | 'interstitial'
  | 'midway'
  | '429'
  | 'rate_recovery'
  | '503'
  | 'disconnect'
  | 'slow_timeout'
  | 'switched_account';

interface MockServerController {
  origin: string;
  setMode(mode: MockServerMode): void;
  getCalls(): number;
  resetCalls(): void;
  close(): Promise<void>;
}

async function startMockOverleafServer(): Promise<MockServerController> {
  let mode: MockServerMode = 'valid';
  let calls = 0;
  let socketPollCount = 0;
  let pendingSocketReplies: string[] = [];

  const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
    calls += 1;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (mode === 'disconnect') {
      req.socket.destroy();
      return;
    }

    if (mode === 'slow_timeout') {
      setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('too slow');
        }
      }, 600).unref();
      return;
    }

    if (mode === '429') {
      res.writeHead(429, { 'Retry-After': '0' });
      res.end('Too Many Requests');
      return;
    }

    if (mode === 'rate_recovery' && calls === 1) {
      res.writeHead(429, { 'Retry-After': '0' });
      res.end('Too Many Requests');
      return;
    }

    if (mode === '401') {
      res.writeHead(401);
      res.end('Unauthorized');
      return;
    }

    if (mode === '403') {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (mode === '503') {
      res.writeHead(503);
      res.end('Service Unavailable');
      return;
    }

    if (mode === 'interstitial') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h1>Service temporarily checking browser</h1></body></html>');
      return;
    }

    const loginHtml =
      '<html><body><form name="loginForm"><input type="password" name="password"></form></body></html>';

    if (mode === 'expired') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(loginHtml);
      return;
    }

    if (mode === 'midway' && calls > 1) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(loginHtml);
      return;
    }

    const cookieHeader = req.headers.cookie ?? '';
    if (!cookieHeader.includes('overleaf_session2=')) {
      res.writeHead(401);
      res.end('Missing session cookie');
      return;
    }

    const switched = mode === 'switched_account' || cookieHeader.includes('second-identity');
    const accountEmail = switched ? 'other-user@example.edu' : 'researcher@example.edu';
    const accountUserId = switched ? 'user-switched-999' : 'user-bound-123';

    if (url.pathname === '/project') {
      const projects =
        mode === 'valid_empty'
          ? []
          : [
              {
                _id: PROJECT_ID,
                name: 'Muho Research Paper',
                lastUpdated: '2026-12-30T00:00:00.000Z',
                owner: { id: accountUserId, email: accountEmail },
              },
            ];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<meta name="ol-csrfToken" content="stub-csrf-token">` +
          `<meta name="ol-usersEmail" content="${accountEmail}">` +
          `<meta name="ol-user_id" content="${accountUserId}">` +
          `<meta name="ol-projects" content='${JSON.stringify(projects)}'>`,
      );
      return;
    }

    if (url.pathname === `/project/${PROJECT_ID}`) {
      if (mode === 'project_403') {
        res.writeHead(403);
        res.end('Forbidden on target project');
        return;
      }
      if (mode === 'project_404') {
        res.writeHead(404);
        res.end('Project not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<meta name="ol-csrfToken" content="stub-csrf-token"><html>Editor</html>`);
      return;
    }

    if (url.pathname === `/project/${PROJECT_ID}/download/zip`) {
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="paper.zip"',
      });
      res.end(MOCK_ZIP);
      return;
    }

    if (url.pathname === '/socket.io/1/') {
      socketPollCount = 0;
      pendingSocketReplies = [];
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('mock-sid-1:60:60:xhr-polling');
      return;
    }

    if (url.pathname === '/socket.io/1/xhr-polling/mock-sid-1') {
      if (req.method === 'GET') {
        socketPollCount += 1;
        if (socketPollCount === 1) {
          const permissionsLevel =
            mode === 'project_readonly'
              ? 'readOnly'
              : mode === 'project_review_only'
                ? 'readAndReview'
                : 'owner';
          const joinEvent = JSON.stringify({
            name: 'joinProjectResponse',
            args: [
              {
                publicId: PROJECT_ID,
                permissionsLevel,
                project: {
                  _id: PROJECT_ID,
                  name: 'Muho Research Paper',
                  rootDoc_id: DOC_ID,
                  rootFolder: [
                    {
                      _id: ROOT_FOLDER_ID,
                      name: 'rootFolder',
                      folders: [],
                      docs: [{ _id: DOC_ID, name: 'main.tex' }],
                      fileRefs: [{ _id: '507f1f77bcf86cd799439013', name: 'fig1.png' }],
                    },
                  ],
                },
              },
            ],
          });
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`5:::${joinEvent}`);
          return;
        }
        if (pendingSocketReplies.length > 0) {
          const reply = pendingSocketReplies.shift() ?? '8::';
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(reply);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('8::');
        return;
      }
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const match = body.match(/^5:(\d+)\+::(.*)$/);
          if (match?.[1] && match[2]) {
            const ackId = Number(match[1]);
            const payload = JSON.parse(match[2]) as { name?: string };
            if (payload.name === 'joinDoc') {
              const lines = INITIAL_TEX.split('\n');
              pendingSocketReplies.push(
                `6:::${ackId}+${JSON.stringify([null, lines, 7, { ops: [] }, {}])}`,
              );
            }
          }
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('1');
        });
        return;
      }
    }

    if (url.pathname === `/project/${PROJECT_ID}/compile`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'success',
          clsiServerId: 'clsi-mock-1',
          outputFiles: [
            { path: 'output.pdf', type: 'pdf', url: `/project/${PROJECT_ID}/output/output.pdf` },
          ],
        }),
      );
      return;
    }

    if (url.pathname === `/project/${PROJECT_ID}/output/output.pdf`) {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(MOCK_PDF);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  };

  const server: Server = createServer(handleRequest);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind mock Overleaf server');
  }
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    setMode(next) {
      mode = next;
    },
    getCalls() {
      return calls;
    },
    resetCalls() {
      calls = 0;
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

describe('KB-119 Overleaf URL validation & redaction', () => {
  it('accepts standard project URLs and rejects invite/share links and credentials', () => {
    const cloud = normalizeOverleafProjectUrl(`https://WWW.OVERLEAF.COM/project/${PROJECT_ID}/`);
    expect(cloud.instanceUrl).toBe('https://www.overleaf.com');
    expect(cloud.projectId).toBe(PROJECT_ID);
    expect(cloud.isOverleafCloud).toBe(true);
    expect(cloud.isLoopback).toBe(false);

    const loopback = normalizeOverleafProjectUrl(`http://127.0.0.1:4321/project/${PROJECT_ID}`);
    expect(loopback.isLoopback).toBe(true);
    expect(loopback.instanceUrl).toBe('http://127.0.0.1:4321');

    const badUrls = [
      'https://www.overleaf.com/read/abcdef123456',
      'https://www.overleaf.com/edit/abcdef123456',
      'https://www.overleaf.com/project/not-a-hex-id',
      `https://user:pass@www.overleaf.com/project/${PROJECT_ID}`,
      `https://www.overleaf.com/project/${PROJECT_ID}?token=secret`,
      `http://latex.example.edu/project/${PROJECT_ID}`,
    ];
    for (const url of badUrls) {
      expect(() => normalizeOverleafProjectUrl(url)).toThrow();
    }

    expect(() => normalizeOverleafInstanceUrl('https://www.overleaf.com/project/123')).toThrow();
  });

  it('redacts Overleaf session cookies in both Overleaf and global Muho redactors', () => {
    const raw = `Cookie: overleaf_session2=${FIXTURE_COOKIE}; OVERLEAF_SESSION=${FIXTURE_COOKIE}; {"sessionCookie":"${FIXTURE_COOKIE}"}`;
    const globalRedacted = redactSecrets(raw);
    const olRedacted = redactOverleafSecrets(raw);

    expect(globalRedacted).not.toContain(FIXTURE_COOKIE);
    expect(olRedacted).not.toContain(FIXTURE_COOKIE);
  });
});

describe('KB-119 Isolated credential store & existing olcli config inspection', () => {
  const tempRoots: string[] = [];

  afterAll(() => {
    for (const dir of tempRoots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('isolates credentials by (machine, instance, account), enforces 0600, refuses symlinks and preserves corrupt JSON', async () => {
    const root = mkdtempSync(join(tmpdir(), 'muho-ol-cred-'));
    tempRoots.push(root);
    const storePath = join(root, 'secrets', 'overleaf.json');
    const store = OverleafCredentialStore.fromFile(storePath);

    await store.set(
      { machine: 'local', instanceUrl: 'https://latex.example.edu', accountKey: 'user-a' },
      { cookie: FIXTURE_COOKIE, accountEmail: 'alice@example.edu', accountUserId: 'user-a' },
    );
    await store.set(
      { machine: 'gpu-node-1', instanceUrl: 'https://latex.example.edu', accountKey: 'user-b' },
      {
        cookie: 'other-cookie-value-00001111',
        accountEmail: 'bob@example.edu',
        accountUserId: 'user-b',
      },
    );

    const fileMode = statSync(storePath).mode & 0o777;
    const dirMode = statSync(join(root, 'secrets')).mode & 0o777;
    expect(fileMode).toBe(0o600);
    expect(dirMode).toBe(0o700);

    const localRec = await store.get({
      machine: 'local',
      instanceUrl: 'https://latex.example.edu',
      accountKey: 'user-a',
    });
    expect(localRec?.cookie).toBe(FIXTURE_COOKIE);
    expect(
      await store.get({
        machine: 'local',
        instanceUrl: 'https://latex.example.edu',
        accountKey: 'user-b',
      }),
    ).toBeNull();

    const sanitized = await store.listSanitized({ machine: 'local' });
    expect(sanitized).toHaveLength(1);
    expect(JSON.stringify(sanitized)).not.toContain(FIXTURE_COOKIE);

    // Corrupt JSON must NOT be overwritten with `{}`!
    const corruptPath = join(root, 'corrupt.json');
    writeFileSync(corruptPath, '{not valid json', { mode: 0o600 });
    const corruptStore = OverleafCredentialStore.fromFile(corruptPath);
    await expect(
      corruptStore.set(
        { machine: 'local', instanceUrl: 'https://latex.example.edu' },
        { cookie: FIXTURE_COOKIE },
      ),
    ).rejects.toThrow();

    // Symlink target must NOT be followed/overwritten!
    const victimPath = join(root, 'victim.txt');
    writeFileSync(victimPath, 'KEEP_ME', 'utf8');
    const symlinkStorePath = join(root, 'symlink-store.json');
    symlinkSync(victimPath, symlinkStorePath);
    const symlinkStore = OverleafCredentialStore.fromFile(symlinkStorePath);
    await expect(
      symlinkStore.set(
        { machine: 'local', instanceUrl: 'https://latex.example.edu' },
        { cookie: FIXTURE_COOKIE },
      ),
    ).rejects.toThrow();
  });

  it('serializes updates by file and refuses a symlinked storage directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'muho-ol-lock-'));
    tempRoots.push(root);
    const path = join(root, 'private', 'store.json');
    const scope = { machine: 'local', instanceUrl: 'https://latex.example.edu' };
    await Promise.all(
      ['one', 'two'].map((accountKey) =>
        OverleafCredentialStore.fromFile(path).set(
          { ...scope, accountKey },
          { cookie: FIXTURE_COOKIE },
        ),
      ),
    );
    expect(await OverleafCredentialStore.fromFile(path).listSanitized()).toHaveLength(2);
    const link = join(root, 'link');
    symlinkSync(join(root, 'private'), link, 'dir');
    await expect(
      OverleafCredentialStore.fromFile(join(link, 'alternate.json')).set(scope, {
        cookie: FIXTURE_COOKIE,
      }),
    ).rejects.toThrow();
    expect(existsSync(join(root, 'private', 'alternate.json'))).toBe(false);
  });

  it('discovers isolated existing olcli credentials with precedence and audits plaintext mode', () => {
    const root = mkdtempSync(join(tmpdir(), 'muho-ol-discover-'));
    tempRoots.push(root);
    const configPath = join(root, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        baseUrl: 'https://latex.example.edu',
        sessionCookieName: 'overleaf.sid',
        sessionCookie: 'config-cookie-1234567890',
      }),
      { mode: 0o644 },
    );
    chmodSync(configPath, 0o644);

    const fromConfig = inspectExistingOlcliCredentials({ configPath, env: {} });
    expect(fromConfig.found).toBe(true);
    expect(fromConfig.source).toBe('existing_olcli_config');
    expect(fromConfig.cookieName).toBe('overleaf.sid');
    expect(fromConfig.configModeOctal).toBe('0644');
    expect(fromConfig.plaintextRiskNote).toContain('0644');
    expect(fromConfig.maskedCookie).not.toContain('config-cookie-1234567890');

    // .olauth overrides config.json
    writeFileSync(join(root, '.olauth'), 'overleaf.sid=olauth-cookie-9999999999', { mode: 0o600 });
    const fromOlAuth = inspectExistingOlcliCredentials({
      configPath,
      olAuthDir: root,
      env: {},
    });
    expect(fromOlAuth.source).toBe('existing_olauth');
    expect(fromOlAuth.credential?.cookie).toBe('olauth-cookie-9999999999');

    // OVERLEAF_SESSION overrides .olauth and config.json
    const fromEnv = inspectExistingOlcliCredentials({
      configPath,
      olAuthDir: root,
      env: { OVERLEAF_SESSION: 'env-cookie-8888888888' },
    });
    expect(fromEnv.source).toBe('env');
    expect(fromEnv.credential?.cookie).toBe('env-cookie-8888888888');
  });
});

describe('KB-119 OverleafAdapter recovery matrix (embedded-sdk & isolated-node)', () => {
  let mock: MockServerController;
  const credential = {
    cookie: FIXTURE_COOKIE,
    cookieName: 'overleaf_session2',
    source: 'existing_olcli_config' as const,
  };

  beforeAll(async () => {
    mock = await startMockOverleafServer();
  });

  afterAll(async () => {
    await mock.close();
  });

  it('probes runtime capabilities in Bun dev mode cleanly', async () => {
    const probe = await probeOverleafRuntime();
    expect(probe.olcliVersion).toBe('1.4.0');
    expect(probe.embeddedSdkAvailable).toBe(true);
    expect(probe.isCompiledBinary).toBe(false);
    expect(probe.selectedMode).toBe('embedded-sdk');
    expect(probe.workerScriptAvailable).toBe(true);
  });

  it('keeps simultaneous logins with the same cookie length and suffix separate', async () => {
    const adapter = new OverleafAdapter();
    mock.setMode('valid');
    try {
      const verify = (cookie: string) =>
        adapter.verifySession({
          instanceUrl: mock.origin,
          credential: { ...credential, cookie },
        });
      const [first, second] = await Promise.all([
        verify('first--identity-1234'),
        verify('second-identity-1234'),
      ]);
      expect(first.account?.accountUserId).toBe('user-bound-123');
      expect(second.account?.accountUserId).toBe('user-switched-999');
    } finally {
      await adapter.dispose();
    }
  });

  it('rejects cross-origin project links and redirects before sending credentials to a different instance', async () => {
    const adapter = new OverleafAdapter();
    mock.resetCalls();
    const redirect = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => Response.redirect(mock.origin + '/project', 302),
    });
    try {
      const access = await adapter.verifyProjectAccess({
        instanceUrl: redirect.url.origin,
        credential,
        projectUrlOrId: mock.origin + '/project/' + PROJECT_ID,
      });
      expect(access.error?.code).toBe('invalid_url');
      const session = await adapter.verifySession({ instanceUrl: redirect.url.origin, credential });
      expect(session.ok).toBe(false);
      expect(mock.getCalls()).toBe(0);
    } finally {
      redirect.stop(true);
      await adapter.dispose();
    }
  });

  for (const mode of ['embedded-sdk', 'isolated-node'] as const) {
    describe(`runtime=${mode}`, () => {
      it('verifies session, target project, ZIP pull, live doc read, OT plan preview, PDF download, and timeout', async () => {
        const adapter = new OverleafAdapter({ runtime: { preferredMode: mode } });
        try {
          mock.setMode('valid');
          mock.resetCalls();

          const session = await adapter.verifySession({
            instanceUrl: mock.origin,
            credential,
          });
          expect(session.ok).toBe(true);
          expect(session.signedIn).toBe(true);
          expect(session.runtimeMode).toBe(mode);
          expect(session.projectCount).toBe(1);
          expect(session.account?.accountEmail).toBe('researcher@example.edu');
          expect(session.account?.accountUserId).toBe('user-bound-123');
          expect(JSON.stringify(session)).not.toContain(FIXTURE_COOKIE);

          const project = await adapter.verifyProjectAccess({
            instanceUrl: mock.origin,
            projectUrlOrId: `${mock.origin}/project/${PROJECT_ID}`,
            credential,
            expectedAccount: {
              accountEmail: 'researcher@example.edu',
              accountUserId: 'user-bound-123',
            },
          });
          expect(project.ok).toBe(true);
          expect(project.projectId).toBe(PROJECT_ID);
          expect(project.permission).toBe('owner');
          expect(project.canEdit).toBe(true);
          expect(project.docCount).toBe(1);
          expect(project.fileCount).toBe(1);

          const zip = await adapter.downloadProjectZip({
            instanceUrl: mock.origin,
            projectId: PROJECT_ID,
            credential,
          });
          expect(Buffer.compare(zip, MOCK_ZIP)).toBe(0);

          const doc = await adapter.readDocument({
            instanceUrl: mock.origin,
            projectId: PROJECT_ID,
            filePath: 'main.tex',
            credential,
          });
          expect(doc.docId).toBe(DOC_ID);
          expect(doc.version).toBe(7);
          expect(doc.content).toBe(INITIAL_TEX);

          const plan = await adapter.planDocumentEdit({
            instanceUrl: mock.origin,
            projectId: PROJECT_ID,
            filePath: 'main.tex',
            content: INITIAL_TEX.replace('Result A', 'Result B'),
            baseContent: INITIAL_TEX,
            credential,
          });
          expect(plan.changed).toBe(true);
          expect(plan.version).toBe(7);
          expect(plan.opCount).toBeGreaterThan(0);

          const pdf = await adapter.downloadCompiledPdf({
            instanceUrl: mock.origin,
            projectId: PROJECT_ID,
            credential,
          });
          expect(Buffer.compare(pdf, MOCK_PDF)).toBe(0);

          // Timeout handling
          mock.setMode('slow_timeout');
          const timedOut = await adapter.verifySession({
            instanceUrl: mock.origin,
            credential,
            timeoutMs: 120,
          });
          expect(timedOut.ok).toBe(false);
          expect(timedOut.error?.code).toBe('timeout');
          expect(timedOut.error?.recoveryAction).toBe('wait_network_retry');
          expect(timedOut.error?.preserveBinding).toBe(true);
        } finally {
          await adapter.dispose();
        }
      });
    });
  }

  it('reproduces and safely classifies all recovery.mjs failure branches (401, 403, single-project 403, read-only, interstitial, midway false-positive, 429 cooldown, rate-recovery, 503, disconnect, account switch)', async () => {
    let fakeNow = 1_700_000_000_000;
    const adapter = new OverleafAdapter({
      runtime: { preferredMode: 'embedded-sdk' },
      rateLimitCooldownMs: 30_000,
      now: () => fakeNow,
    });

    try {
      // 1. Login form returned (expired)
      mock.setMode('expired');
      const expired = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(expired.ok).toBe(false);
      expect(expired.error?.code).toBe('session_expired');
      expect(expired.error?.recoveryAction).toBe('reauth_bound_node');
      expect(expired.error?.preserveBinding).toBe(true);

      // 2. HTTP 401
      mock.setMode('401');
      const status401 = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(status401.error?.code).toBe('session_expired');
      expect(status401.error?.httpStatus).toBe(401);

      // 3. Session-level HTTP 403
      mock.setMode('403');
      const status403 = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(status403.error?.code).toBe('session_expired');
      expect(status403.error?.httpStatus).toBe(403);

      // 4. Single-project 403 while session remains valid -> permission_denied (NOT session_expired!)
      mock.setMode('project_403');
      const project403 = await adapter.verifyProjectAccess({
        instanceUrl: mock.origin,
        projectUrlOrId: PROJECT_ID,
        credential,
      });
      expect(project403.ok).toBe(false);
      expect(project403.error?.code).toBe('permission_denied');
      expect(project403.error?.recoveryAction).toBe('reverify_permission');
      expect(project403.requiresReauth).toBe(false);
      expect(project403.preserveBinding).toBe(true);

      // 5. Read-only collaborator on target project -> permission_denied
      mock.setMode('project_readonly');
      const readOnly = await adapter.verifyProjectAccess({
        instanceUrl: mock.origin,
        projectUrlOrId: PROJECT_ID,
        credential,
        requireEditPermission: true,
      });
      expect(readOnly.ok).toBe(false);
      expect(readOnly.permission).toBe('readOnly');
      expect(readOnly.canEdit).toBe(false);
      expect(readOnly.error?.code).toBe('permission_denied');
      expect(readOnly.requiresReauth).toBe(false);
      expect(readOnly.preserveBinding).toBe(true);

      // 6. Interstitial 200 OK without CSRF -> preserve existing session
      mock.setMode('interstitial');
      const interstitial = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(interstitial.ok).toBe(false);
      expect(interstitial.error?.code).toBe('interstitial_blocked');
      expect(interstitial.error?.recoveryAction).toBe('preserve_and_warn');
      expect(interstitial.error?.requiresReauth).toBe(false);
      expect(interstitial.error?.preserveBinding).toBe(true);

      // 7. Midway false-positive (call 1 healthy, call 2 login form) -> CAUGHT as session_expired!
      mock.setMode('midway');
      mock.resetCalls();
      const midway = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(midway.ok).toBe(false);
      expect(midway.signedIn).toBe(false);
      expect(midway.error?.code).toBe('session_expired');
      expect(midway.error?.preserveBinding).toBe(true);
      expect(mock.getCalls()).toBe(3);

      // 8. Genuine 0-project account -> emptyListSuspicious=true, target project still verified independently
      mock.setMode('valid_empty');
      const emptyOk = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(emptyOk.ok).toBe(true);
      expect(emptyOk.projectCount).toBe(0);
      expect(emptyOk.emptyListSuspicious).toBe(true);

      // 9. Continuous 429 -> SDK runs 6 requests, outer cooldown blocks immediate follow-up
      mock.setMode('429');
      mock.resetCalls();
      const rateLimited = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(rateLimited.ok).toBe(false);
      expect(rateLimited.error?.code).toBe('rate_limited');
      expect(rateLimited.error?.recoveryAction).toBe('cooldown_rate_limit');
      expect(rateLimited.error?.cooldownUntilMs).toBe(fakeNow + 30_000);
      expect(mock.getCalls()).toBe(6);

      // Follow-up during cooldown must NOT hit server
      const duringCooldown = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(duringCooldown.ok).toBe(false);
      expect(duringCooldown.error?.code).toBe('rate_limited');
      expect(mock.getCalls()).toBe(6);

      // Advance clock past cooldown & test rate-recovery (first 429 then healthy)
      fakeNow += 31_000;
      mock.setMode('rate_recovery');
      mock.resetCalls();
      const recovered429 = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(recovered429.ok).toBe(true);
      expect(mock.getCalls()).toBe(3);

      // 10. HTTP 503 -> wait_network_retry
      mock.setMode('503');
      const status503 = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(status503.ok).toBe(false);
      expect(status503.error?.code).toBe('server_error');
      expect(status503.error?.recoveryAction).toBe('wait_network_retry');
      expect(status503.error?.preserveBinding).toBe(true);

      // 11. TCP disconnect -> network_error, then recovered + single-flight coalescing
      mock.setMode('disconnect');
      const disconnected = await adapter.verifySession({ instanceUrl: mock.origin, credential });
      expect(disconnected.ok).toBe(false);
      expect(disconnected.error?.code).toBe('network_error');
      expect(disconnected.error?.recoveryAction).toBe('wait_network_retry');

      mock.setMode('valid');
      mock.resetCalls();
      const [r1, r2] = await Promise.all([
        adapter.verifySession({ instanceUrl: mock.origin, credential }),
        adapter.verifySession({ instanceUrl: mock.origin, credential }),
      ]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(mock.getCalls()).toBe(2); // Single-flight coalesced into one check!

      // 12. Account-switch protection -> pauses and requires explicit user choice
      mock.setMode('switched_account');
      const switched = await adapter.verifyProjectAccess({
        instanceUrl: mock.origin,
        projectUrlOrId: PROJECT_ID,
        credential,
        expectedAccount: {
          accountEmail: 'researcher@example.edu',
          accountUserId: 'user-bound-123',
        },
      });
      expect(switched.ok).toBe(false);
      expect(switched.error?.code).toBe('account_mismatch');
      expect(switched.error?.recoveryAction).toBe('pause_account_switch');
      expect(switched.requiresUserAccountChoice).toBe(true);
      expect(switched.preserveBinding).toBe(true);
      expect(switched.account?.accountEmail).toBe('other-user@example.edu');
    } finally {
      await adapter.dispose();
    }
  });

  it('cancels an in-flight isolated-node worker cleanly via AbortSignal without leaking credentials or processes', async () => {
    const adapter = new OverleafAdapter({
      runtime: { preferredMode: 'isolated-node' },
    });
    const abort = new AbortController();
    mock.setMode('slow_timeout');
    setTimeout(() => abort.abort(), 60).unref();

    try {
      const result = await adapter.verifySession({
        instanceUrl: mock.origin,
        credential,
        timeoutMs: 5000,
        signal: abort.signal,
      });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('login_cancelled');
      expect(JSON.stringify(result)).not.toContain(FIXTURE_COOKIE);
    } finally {
      await adapter.dispose();
    }
  });
});

describe('KB-119 Explicit, cancellable isolated browser login (mock browser, zero visible window)', () => {
  let mock: MockServerController;
  const tempRoots: string[] = [];

  beforeAll(async () => {
    mock = await startMockOverleafServer();
  });

  afterAll(async () => {
    await mock.close();
    for (const dir of tempRoots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createMockBrowser(options: {
    cookiesSequence: Array<Array<{ name: string; value: string; domain: string }>>;
    onStop?: () => void;
    closeEarlyAfterMs?: number;
  }): OverleafStartBrowser {
    return async (_profileDir, _loginUrl, _signal): Promise<OverleafRunningBrowser> => {
      let pollIndex = 0;
      let resolveExit: () => void = () => {};
      const exited = new Promise<void>((resolve) => {
        resolveExit = resolve;
      });
      if (options.closeEarlyAfterMs !== undefined) {
        setTimeout(() => resolveExit(), options.closeEarlyAfterMs).unref();
      }
      return {
        cdp: {
          async send(method) {
            if (method === 'Target.getTargets') {
              return { targetInfos: [{ type: 'page', targetId: 'page-1' }] };
            }
            if (method === 'Target.attachToTarget') {
              return { sessionId: 'session-1' };
            }
            if (method === 'Network.getCookies') {
              const idx = Math.min(pollIndex, options.cookiesSequence.length - 1);
              pollIndex += 1;
              return { cookies: options.cookiesSequence[idx] ?? [] };
            }
            return {};
          },
          close() {},
        },
        exited,
        async stop() {
          options.onStop?.();
          resolveExit();
        },
      };
    };
  }

  it('completes isolated login, ignores non-instance cookies, persists to Muho store, and deletes temp profile', async () => {
    mock.setMode('valid');
    const root = mkdtempSync(join(tmpdir(), 'muho-ol-login-'));
    tempRoots.push(root);
    const store = OverleafCredentialStore.fromFile(join(root, 'creds.json'));
    const adapter = new OverleafAdapter({ credentialStore: store });

    let createdProfile = '';
    let stopped = false;

    const result = await adapter.startBrowserLogin({
      instanceUrl: mock.origin,
      pollMs: 15,
      tmpRoot: root,
      onProfileCreated: (dir) => {
        createdProfile = dir;
      },
      persistScope: { machine: 'local', instanceUrl: mock.origin },
      startBrowser: createMockBrowser({
        cookiesSequence: [
          [{ name: 'google_sso', value: 'sso-unrelated', domain: 'accounts.google.com' }],
          [
            { name: 'google_sso', value: 'sso-unrelated', domain: 'accounts.google.com' },
            { name: 'overleaf_session2', value: FIXTURE_COOKIE, domain: '127.0.0.1' },
          ],
        ],
        onStop: () => {
          stopped = true;
        },
      }),
    });

    expect(result.ok).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.account?.accountEmail).toBe('researcher@example.edu');
    expect(result.ephemeralCredential).toBeUndefined(); // Persisted; raw cookie not echoed back
    expect(JSON.stringify(result)).not.toContain(FIXTURE_COOKIE);
    expect(stopped).toBe(true);
    expect(createdProfile).not.toBe('');
    expect(existsSync(createdProfile)).toBe(false);

    const saved = await store.get({
      machine: 'local',
      instanceUrl: mock.origin,
      accountKey: 'user-bound-123',
    });
    expect(saved?.cookie).toBe(FIXTURE_COOKIE);
  });

  it('aborts cleanly on explicit cancel, preserves form, stops browser, and deletes temp profile', async () => {
    mock.setMode('valid');
    const root = mkdtempSync(join(tmpdir(), 'muho-ol-cancel-'));
    tempRoots.push(root);
    const adapter = new OverleafAdapter();
    const abort = new AbortController();
    let createdProfile = '';
    let stopped = false;

    setTimeout(() => abort.abort(), 40).unref();

    const result = await adapter.startBrowserLogin({
      instanceUrl: mock.origin,
      pollMs: 25,
      signal: abort.signal,
      tmpRoot: root,
      onProfileCreated: (dir) => {
        createdProfile = dir;
      },
      startBrowser: createMockBrowser({
        cookiesSequence: [[]],
        onStop: () => {
          stopped = true;
        },
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.cancelled).toBe(true);
    expect(result.error?.code).toBe('login_cancelled');
    expect(result.preserveForm).toBe(true);
    expect(result.preserveBinding).toBe(true);
    expect(stopped).toBe(true);
    expect(createdProfile).not.toBe('');
    expect(existsSync(createdProfile)).toBe(false);
  });

  it('pauses and preserves store on account switch during re-login', async () => {
    mock.setMode('switched_account');
    const root = mkdtempSync(join(tmpdir(), 'muho-ol-switch-'));
    tempRoots.push(root);
    const store = OverleafCredentialStore.fromFile(join(root, 'creds.json'));
    const adapter = new OverleafAdapter({ credentialStore: store });

    const result = await adapter.startBrowserLogin({
      instanceUrl: mock.origin,
      pollMs: 15,
      tmpRoot: root,
      expectedAccount: {
        accountEmail: 'researcher@example.edu',
        accountUserId: 'user-bound-123',
      },
      persistScope: { machine: 'local', instanceUrl: mock.origin, accountKey: 'user-bound-123' },
      startBrowser: createMockBrowser({
        cookiesSequence: [
          [{ name: 'overleaf_session2', value: FIXTURE_COOKIE, domain: '127.0.0.1' }],
        ],
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('account_mismatch');
    expect(result.requiresUserAccountChoice).toBe(true);
    expect(result.preserveBinding).toBe(true);
    // Must NOT have persisted the switched account under the bound key!
    expect(
      await store.get({ machine: 'local', instanceUrl: mock.origin, accountKey: 'user-bound-123' }),
    ).toBeNull();
  });

  it('reports browser_unavailable cleanly on headless Linux without display', async () => {
    const adapter = new OverleafAdapter();
    const result = await adapter.startBrowserLogin({
      instanceUrl: mock.origin,
      platform: 'linux',
      env: {},
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('browser_unavailable');
    expect(result.preserveForm).toBe(true);
  });
});

describe('KB-119 Unknown-write reconciliation (all 11 reconcile.mjs branches)', () => {
  const base = 'Intro\n\nMethods\n\nA\n';
  const approved = base.replace('A', 'B');
  const snapshot = { base, approved, current: approved, remote: approved };

  const scenarios: Array<
    [
      OverleafWriteReconcileDecision,
      Partial<typeof snapshot> & {
        accountMatches?: boolean;
        targetMatches?: boolean;
        binary?: boolean;
        docVersionMoved?: boolean;
      },
    ]
  > = [
    ['verified', {}],
    ['verified-new-draft', { current: `${base}C` }],
    ['rebind-required', { accountMatches: false }],
    ['rebind-required', { targetMatches: false }],
    ['verify-later', { remote: undefined }],
    ['offer-retry', { remote: base }],
    ['new-approval', { remote: base, docVersionMoved: true }],
    ['new-approval', { remote: base, current: `${base}D` }],
    ['manual-review', { remote: 'other', binary: true }],
    ['preview-merge', { remote: base.replace('Intro', 'Remote intro') }],
    ['conflict', { remote: base.replace('A', 'C') }],
  ];

  it('matches all 11 branches via OverleafAdapter (@aloth/olcli merge3Way)', async () => {
    const adapter = new OverleafAdapter({ runtime: { preferredMode: 'embedded-sdk' } });
    for (const [expected, override] of scenarios) {
      const result = await adapter.reconcileUnknownWrite({ ...snapshot, ...override });
      expect(result.decision).toBe(expected);
      if (expected === 'preview-merge') {
        expect(result.mergedText).toContain('Remote intro');
        expect(result.mergedText).toContain('B');
      }
      if (expected === 'conflict') {
        expect((result.conflicts ?? []).length).toBeGreaterThan(0);
      }
    }
  });

  it('matches all 11 branches via pure conservativeMerge3Way fallback', () => {
    for (const [expected, override] of scenarios) {
      const result = reconcileUnknownWriteOutcome(
        { ...snapshot, ...override },
        conservativeMerge3Way,
      );
      expect(result.decision).toBe(expected);
    }
  });
});
