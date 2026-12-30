import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import type { OverleafBinding } from '@muho/shared';
import AdmZip from 'adm-zip';
import { MuhoDaemon } from '../src/daemon/server.ts';
import { OverleafCredentialStore } from '../src/overleaf/credentials.ts';
import { previewLocalOverleafProject, unpackOverleafZip } from '../src/storage/overleaf-project.ts';

const projectId = '507f1f77bcf86cd799439011';
const doc = { _id: '507f1f77bcf86cd799439012', name: 'main.tex' };
const image = { _id: '507f1f77bcf86cd799439013', name: 'fig.png' };
const mission = { mission: { id: 'paper', name: '论文', template: 'research' } };
const secret = 'only-for-local-testing';
let remote = 'Paper source';
const png = Buffer.from([0, 1, 255]);

function instance() {
  let reply = '';
  const zip = new AdmZip();
  zip.addFile('main.tex', remote);
  zip.addFile('fig.png', png);
  const project = {
    _id: projectId,
    name: 'Paper',
    rootDoc_id: doc._id,
    rootFolder: [{ _id: 'root', name: 'rootFolder', docs: [doc], fileRefs: [image], folders: [] }],
  };
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      if (!req.headers.get('cookie')?.includes(secret)) return new Response('', { status: 401 });
      const path = new URL(req.url).pathname;
      if (path === `/project/${projectId}/download/zip`) {
        await onDownload?.();
        return new Response(new Uint8Array(zip.toBuffer()));
      }
      if (path === `/project/${projectId}/file/${image._id}`) return new Response(png);
      if (path.startsWith('/project')) {
        return new Response(
          '<meta name="ol-csrfToken" content="csrf"><meta name="ol-user_id" content="alice">' +
            '<meta name="ol-usersEmail" content="alice@example.com"><meta name="ol-projects" content="[]">',
        );
      }
      if (path === '/socket.io/1/') {
        reply = `5:::${JSON.stringify({
          name: 'joinProjectResponse',
          args: [{ publicId: projectId, permissionsLevel: 'owner', project }],
        })}`;
        return new Response('sid:60:60:xhr-polling');
      }
      if (path === '/socket.io/1/xhr-polling/sid') {
        if (req.method === 'GET') return new Response(reply);
        const ack = (await req.text()).match(/^5:(\d+)\+::.*joinDoc/);
        if (ack) reply = `6:::${ack[1]}+${JSON.stringify([null, [remote], 1, { ops: [] }, {}])}`;
        return new Response('1');
      }
      return new Response('', { status: 404 });
    },
  });
}

let root: string;
let muhoHome: string;
let hc: MockHcClient;
let daemon: MuhoDaemon;
let server: ReturnType<typeof instance>;
let config: { directory: string; machine: string; projectUrl: string };
let endpoint: string;
let token: string;
let onDownload: (() => Promise<void>) | undefined;

async function boot() {
  daemon = new MuhoDaemon({ muhoHome, hc, port: 0, enableBackgroundLoops: false });
  const info = await daemon.start(0);
  endpoint = `${info.url}/api/ui/missions`;
  token = info.token;
}

beforeEach(async () => {
  remote = 'Paper source';
  onDownload = undefined;
  root = realpathSync(mkdtempSync(join(tmpdir(), 'muho-binding-')));
  muhoHome = join(root, 'home');
  hc = new MockHcClient();
  server = instance();
  const instanceUrl = server.url.origin;
  config = {
    directory: join(root, 'draft'),
    machine: 'local',
    projectUrl: `${instanceUrl}/project/${projectId}`,
  };
  await OverleafCredentialStore.fromFile(join(muhoHome, 'overleaf', 'credentials.json')).set(
    { machine: 'local', instanceUrl },
    { cookie: secret, accountUserId: 'alice' },
  );
  await boot();
});

afterEach(async () => {
  await daemon.stop();
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

async function api(method: string, path: string, body?: unknown, status = 200) {
  const response = await fetch(endpoint + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  expect(text).not.toContain(secret);
  expect(response.status, text.slice(0, 600)).toBe(status);
  return JSON.parse(text) as {
    mission: { overleaf: OverleafBinding };
    nodes: { id: string }[];
    overleafDifferences?: string[];
  };
}

test('creates a single editable maintainer, preserves drafts, and invalidates old generations', async () => {
  mkdirSync(config.directory);
  const source = join(config.directory, 'main.tex');
  writeFileSync(source, 'my draft');
  const preview = await previewLocalOverleafProject(muhoHome, config, new AbortController().signal);
  expect(preview).toMatchObject({ different: ['main.tex'], missing: ['fig.png'] });
  expect(existsSync(join(config.directory, 'fig.png'))).toBe(false);
  const created = await api('POST', '', { mission, overleaf: config }, 201);
  const first = created.mission.overleaf;
  expect(first).toMatchObject({
    ...config,
    state: 'ready',
    nodeId: 'ol-maintainer',
    rootDoc: 'main.tex',
  });
  expect(created.overleafDifferences).toEqual(['main.tex']);
  expect(readFileSync(source, 'utf8')).toBe('my draft');
  expect(readFileSync(join(config.directory, 'fig.png'))).toEqual(png);
  const base = join(
    muhoHome,
    'overleaf',
    'projects',
    'paper',
    first.generation,
    'base',
    'main.tex',
  );
  expect(readFileSync(base, 'utf8')).toBe(remote);
  expect(readFileSync(daemon.store.missionYamlPath('paper'), 'utf8')).not.toContain(secret);
  const credentials = encodeURIComponent(join(muhoHome, 'overleaf', 'credentials.json'));
  await api(
    'GET',
    `/paper/files/read?scope=node:ol-maintainer&external_path=${credentials}`,
    undefined,
    403,
  );
  const route = '/paper/nodes/ol-maintainer';
  await api('PATCH', route, { name: '论文', agent: { role: 'Revise' } });
  const again = await api('PATCH', '/paper', { overleaf: { ...config, autoSync: true } });
  expect(again.mission.overleaf.generation).toBe(first.generation);
  expect(again.nodes).toHaveLength(1);
  expect(await hc.terminalList()).toHaveLength(1);
  const moved = { ...config, directory: join(root, 'next') };
  const rebound = await api('PATCH', '/paper', { overleaf: moved });
  expect(rebound.mission.overleaf.state).toBe('ready');
  expect(rebound.mission.overleaf.generation).not.toBe(first.generation);
  expect(daemon.store.readMissionYaml('paper').nodes[0]).toMatchObject({
    name: '论文',
    agent: { role: 'Revise' },
    workspace: { path: moved.directory },
  });
  expect((await hc.terminalList())[0].cwd).toBe(moved.directory);
  await api('POST', '/paper/archive');
  await api('POST', '/paper/restore');
  const restored = await api('GET', '/paper');
  expect(restored.mission.overleaf.state).toBe('paused');
  expect(restored.mission.overleaf.generation).not.toBe(rebound.mission.overleaf.generation);
  await api('PATCH', '/paper', { overleaf: moved });
  await api('PATCH', route, { workspace: { path: join(root, 'other') } });
  expect((await api('GET', '/paper')).mission.overleaf.state).toBe('paused');
  await api('DELETE', route);
  expect((await api('GET', '/paper')).mission.overleaf.state).toBe('paused');
  const replaced = await api('PATCH', '/paper', { overleaf: moved });
  expect(replaced.nodes).toHaveLength(1);
  expect(replaced.mission.overleaf.state).toBe('ready');
  const general = await api('PATCH', '/paper', { template: 'general' });
  expect(general.mission.overleaf).toBeNull();
  expect(general.nodes).toHaveLength(1);
  const enabled = await api('PATCH', '/paper', { template: 'research', overleaf: moved });
  expect(enabled.mission.overleaf.state).toBe('ready');
  expect(enabled.nodes).toHaveLength(1);
  expect(readFileSync(base, 'utf8')).toBe(remote);
  expect(readFileSync(source, 'utf8')).toBe('my draft');
});

test('binds mid-Mission, resumes after launch failure and restart, and unlinks without deleting', async () => {
  await api('POST', '', { mission }, 201);
  const run = hc.terminalRun.bind(hc);
  hc.terminalRun = async () => {
    throw new Error('offline');
  };
  const failed = await api('PATCH', '/paper', { overleaf: config });
  expect(failed.mission.overleaf.state).toBe('error');
  expect(failed.mission.overleaf.error).toContain('start maintainer');
  expect(failed.nodes).toHaveLength(1);
  await daemon.stop();
  hc.terminalRun = run;
  await boot();
  const draft = join(config.directory, 'main.tex');
  writeFileSync(draft, 'edited while offline');
  rmSync(join(config.directory, 'fig.png'));
  const base = join(
    muhoHome,
    'overleaf',
    'projects',
    'paper',
    failed.mission.overleaf.generation,
    'base',
    'main.tex',
  );
  writeFileSync(base, 'corrupt');
  const blocked = await api('PATCH', '/paper', { overleaf: config });
  expect(blocked.mission.overleaf.state).toBe('error');
  expect(await hc.terminalList()).toHaveLength(0);
  writeFileSync(base, remote);
  const retries = await Promise.all([1, 2].map(() => api('PATCH', '/paper', { overleaf: config })));
  for (const retry of retries) {
    expect(retry.mission.overleaf.state).toBe('ready');
    expect(retry.mission.overleaf.generation).toBe(failed.mission.overleaf.generation);
    expect(retry.nodes).toHaveLength(1);
  }
  expect(await hc.terminalList()).toHaveLength(1);
  const unbound = await api('PATCH', '/paper', { overleaf: null });
  expect(unbound.mission.overleaf).toBeNull();
  expect(unbound.nodes).toHaveLength(1);
  expect(readFileSync(draft, 'utf8')).toBe('edited while offline');
  expect(existsSync(join(config.directory, 'fig.png'))).toBe(false);
});

test('rejects invalid parameters, unauthorized origins, forged state and overlapping destinations', async () => {
  const link = join(root, 'link');
  symlinkSync(muhoHome, link);
  for (const patch of [
    { projectUrl: `${config.projectUrl}?token=test` },
    { projectUrl: `https://example.invalid/project/${projectId}` },
    { machine: 'remote' },
    { directory: join(link, 'paper') },
    { directory: root },
    { directory: 'relative' },
    { state: 'ready' },
  ]) {
    await api('POST', '', { mission, overleaf: { ...config, ...patch } }, 400);
  }
  expect(daemon.store.listMissions()).toHaveLength(0);
  const general = { mission: { ...mission.mission, template: 'general' } };
  await api('POST', '', { mission: general, overleaf: config }, 400);
  await api('POST', '', { mission: general }, 201);
  await api('PATCH', '/paper', { overleaf: config }, 400);
  const node = {
    id: 'ol-maintainer',
    hc: { machine: 'local', space: 'paper', tag: 'old' },
    workspace: { path: join(root, 'old') },
    agent: null,
  };
  await api('POST', '/paper/nodes', { node }, 201);
  await api('PATCH', '/paper', { template: 'research', overleaf: config }, 409);
  expect(existsSync(config.directory)).toBe(false);
  const valid = await api('PATCH', '/paper', {
    template: 'research',
    overleaf: { ...config, nodeId: 'writer' },
  });
  expect(valid.mission.overleaf.nodeId).toBe('writer');
  expect(valid.nodes).toHaveLength(2);
  await api(
    'POST',
    '',
    {
      mission: { mission: { ...mission.mission, id: 'two' } },
      overleaf: config,
    },
    409,
  );
});

test('unlink while downloading invalidates the pending generation before any file or node write', async () => {
  await api('POST', '', { mission }, 201);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  onDownload = async () => {
    started.resolve();
    await finish.promise;
  };
  const binding = api('PATCH', '/paper', { overleaf: config });
  await started.promise;
  try {
    const pending = await api('GET', '/paper');
    expect(pending.mission.overleaf.state).toBe('pending');
    await api('PATCH', '/paper', { overleaf: null });
  } finally {
    finish.resolve();
  }
  expect((await binding).mission.overleaf).toBeNull();
  expect(existsSync(config.directory)).toBe(false);
  expect(daemon.store.listNodeRows('paper')).toEqual([]);
});

test('refuses an existing local file link, preserves the created Mission and retries in place', async () => {
  mkdirSync(config.directory);
  const outside = join(root, 'outside.tex');
  writeFileSync(outside, 'outside');
  const target = join(config.directory, 'main.tex');
  symlinkSync(outside, target);
  const failed = await api('POST', '', { mission, overleaf: config }, 201);
  expect(failed.mission.overleaf.state).toBe('error');
  expect(failed.nodes).toEqual([]);
  expect(readFileSync(outside, 'utf8')).toBe('outside');
  expect(existsSync(join(config.directory, 'fig.png'))).toBe(false);
  rmSync(target);
  const result = await api('PATCH', '/paper', { overleaf: config });
  expect(result.mission.overleaf).toMatchObject({
    state: 'ready',
    generation: failed.mission.overleaf.generation,
  });
  expect(result.nodes).toHaveLength(1);
  expect(readFileSync(target, 'utf8')).toBe(remote);
});

test('operator session, agent completion, diff, approval and stale generation use the same binding', async () => {
  const created = await api('POST', '', { mission, overleaf: { ...config, autoSync: true } }, 201);
  const { generation, nodeId } = created.mission.overleaf;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const path = endpoint + '/paper/overleaf/';
  const request = async (route: string, body?: object, expected = 200) => {
    const res = await fetch(path + route + (body ? '' : '?generation=' + generation), {
      headers,
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify({ generation, ...body }) : undefined,
    });
    const json = await res.json();
    expect(JSON.stringify(json)).not.toContain(secret);
    expect(res.status, JSON.stringify(json).slice(0, 200)).toBe(expected);
    return json as {
      pending: boolean;
      changed: number;
      revision: string;
      scheduled: boolean;
      files: { path: string }[];
    };
  };
  const nodeToken = daemon.auth.issueNodeToken('paper', nodeId);
  expect(
    (
      await fetch(path + 'sync/status?generation=' + generation, {
        headers: { Authorization: 'Bearer ' + nodeToken },
      })
    ).status,
  ).toBe(403);
  await request('compile', undefined, 404);
  await request('sync/preview', { generation: 'obsolete' }, 409);
  writeFileSync(join(config.directory, 'main.tex'), 'Agent edit');
  daemon.store.patchNodeRuntime('paper', nodeId, { hcStatus: 'done', completionId: 'first' });
  const done = {
    type: 'node.status',
    state: 'live',
    hcStatus: 'done',
    completionId: 'first',
    nodeId,
  };
  daemon.broadcastMissionEvent('paper', done);
  for (let i = 0; i < 40 && !(await request('sync/status')).pending; i++) await Bun.sleep(5);
  expect((await request('sync/status')).pending).toBe(true);
  await request('sync/dismiss', {});
  daemon.broadcastMissionEvent('paper', done);
  expect((await request('sync/status')).pending).toBe(false);
  const preview = await request('sync/preview', {});
  expect(preview.files.map((f) => f.path)).toEqual(['main.tex']);
  const publish = { revision: preview.revision, files: ['main.tex'], schedule: true };
  expect((await request('sync/publish', publish)).scheduled).toBe(true);
  await request('sync/cancel', {});
  expect((await request('sync/status')).scheduled).toBe(false);
  expect(await request('sync/history')).toHaveLength(1);
  await api('PATCH', '/paper', { overleaf: null });
  await request('sync/publish', publish, 409);
});

test('resuming a paused project retains history and never adopts a collaborator edit as the new base', async () => {
  const first = (await api('POST', '', { mission, overleaf: config }, 201)).mission.overleaf;
  writeFileSync(join(config.directory, 'main.tex'), 'local draft');
  daemon.papers.noteChange('paper', first.nodeId);
  const history = '/paper/overleaf/sync/history?generation=';
  expect(await api('GET', history + first.generation)).toHaveLength(1);
  await api('POST', '/paper/archive');
  remote = 'collaborator draft';
  await api('POST', '/paper/restore');
  const rebound = (await api('PATCH', '/paper', { overleaf: config })).mission.overleaf;
  expect(rebound.generation).not.toBe(first.generation);
  expect(await api('GET', history + rebound.generation)).toHaveLength(1);
  const preview = await api('POST', '/paper/overleaf/sync/preview', {
    generation: rebound.generation,
  });
  expect(preview).toMatchObject({
    files: [
      {
        kind: 'conflict',
        path: 'main.tex',
        base: 'Paper source',
        remote: 'collaborator draft',
        local: 'local draft',
      },
    ],
  });
});

test('rejects path traversal, symlinks, and ambiguous archive names', () => {
  for (const name of ['../escape', '/absolute', 'a\\b', '.git/config', 'C:/absolute']) {
    const zip = new AdmZip();
    const entry = zip.addFile('main.tex', remote);
    entry.entryName = name;
    expect(() => unpackOverleafZip(zip.toBuffer())).toThrow();
  }
  const link = new AdmZip();
  link.addFile('link', '../target').attr = (0o120777 << 16) >>> 0;
  expect(() => unpackOverleafZip(link.toBuffer())).toThrow();
  const alias = new AdmZip();
  alias.addFile('Doc.tex', remote);
  alias.addFile('doc.tex', remote);
  expect(() => unpackOverleafZip(alias.toBuffer())).toThrow();
});
