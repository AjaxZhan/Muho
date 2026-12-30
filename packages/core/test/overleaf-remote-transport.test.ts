import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import AdmZip from 'adm-zip';
import { defaultOlcliConfigPath } from '../src/overleaf/credentials.ts';
import { paperTarget } from '../src/overleaf/remote-build.ts';
import * as command from '../src/overleaf/remote-commands.ts';
import { PART_BYTES } from '../src/overleaf/remote-protocol.ts';
import { PaperRemoteTransport } from '../src/overleaf/remote-transport.ts';

const entrySource = `
const request = await Bun.stdin.json();
const success = result => console.log(JSON.stringify({ ok: true, result }));
switch (request.action) {
  case 'pdf':
    const pdf = Buffer.alloc(10 * 1024 * 1024, 0x76);
    pdf.write('%PDF-1.7');
    pdf.write('%%EOF', pdf.length - 5);
    success(pdf.toString('base64'));
    break;
  case 'oversize':
    success('a'.repeat(32 * 1024 * 1024));
    break;
  case 'secret':
    success({ nested: [{sessionCookie: 'should-stay-remote'}] });
    break;
  case 'error':
    console.error('stderr-stays-remote');
    console.log(JSON.stringify({ ok: false, error: { kind: 'permission_denied', message: 'Cannot edit' } }));
    break;
  case 'sleep':
    await Bun.write(process.env.HOME + '/started', '1');
    await Bun.sleep(5000);
    await Bun.write(process.env.HOME + '/published', '1');
    success('late');
    break;
  default: success(request);
}
`;

test('maps only supported execution machine targets', () => {
  expect(paperTarget('Darwin x86_64')).toBe('bun-darwin-x64');
  expect(paperTarget('Darwin arm64')).toBe('bun-darwin-arm64');
  expect(paperTarget('Linux x86_64')).toBe('bun-linux-x64');
  expect(paperTarget('Linux aarch64')).toBe('bun-linux-arm64');
  expect(() => paperTarget('Linux unknown')).toThrow('Linux or macOS');
});

describe.skipIf(process.platform === 'win32')('remote paper transport on isolated MockHc', () => {
  const machine = { name: 'paper', id: 'machine-1', state: 'connected' as const };
  const hc = new MockHcClient({ machines: [machine] });
  let temp: string;
  let home: string;
  let root: string;
  let transport: PaperRemoteTransport;
  let binaryUploads = 0;
  let reads = 0;
  let actions = 0;
  let failRead = false;
  let onUpload: ((path: string) => void) | undefined;
  let corruptRead = false;
  let leaked = false;

  beforeAll(() => {
    temp = realpathSync(mkdtempSync(join(import.meta.dir, '.paper-test-')));
    home = join(temp, "remote ' $(touch injected)");
    root = join(home, '.muho-paper-remote');
    mkdirSync(home, { mode: 0o700 });
    const entry = join(temp, 'mock.ts');
    writeFileSync(entry, entrySource);
    transport = new PaperRemoteTransport(hc, { entry, tmpDir: temp, prebuiltDir: '' });
    hc.fileWrite = async ({ on, path, data }) => {
      expect(on).toBe(machine.name);
      expect(path.startsWith(`${root}/job-`)).toBe(true);
      expect(data).toBeInstanceOf(Uint8Array);
      expect(data.length).toBeLessThanOrEqual(PART_BYTES);
      if (basename(path).startsWith('binary.') && path.endsWith('.0')) binaryUploads++;
      writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
      if (basename(path).startsWith('request.')) onUpload?.(path);
      return { bytes: data.length, path };
    };
    hc.execHandler = async ({ argv, on, input }) => {
      expect(on).toBe(machine.name);
      expect(input).toBeUndefined();
      if (argv?.[0] !== '/bin/sh') throw new Error('unexpected command');
      if (argv.join(' ').includes('payload-marker')) leaked = true;
      if (argv[2] === command.execute) actions++;
      if (argv[2] === command.read) {
        reads++;
        if (failRead) throw new Error('sensitive RPC error');
      }
      const proc = Bun.spawn(argv, {
        cwd: home,
        env: { HOME: home, PATH: '/bin:/usr/bin:/usr/sbin:/sbin', TMPDIR: temp },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).bytes(),
        new Response(proc.stderr).bytes(),
      ]);
      if (corruptRead && argv[2] === command.read) stdout[0] = 0;
      if (Buffer.from(stdout).includes('should-stay-remote') || (stderr.length > 0 && code === 0))
        leaked = true;
      return {
        code,
        signal: null,
        truncated: stdout.length > 8 * 1024 * 1024,
        timed_out: false,
        ms: 1,
        stdout: Buffer.from(stdout).toString('base64'),
        stderr: Buffer.from(stderr).toString('base64'),
      };
    };
  });

  afterAll(async () => {
    await transport.dispose();
    rmSync(temp, { recursive: true, force: true });
  });

  function jobs() {
    return readdirSync(root).filter((name) => name.startsWith('job-'));
  }

  test('rejects disconnected machines, secrets and oversized requests before upload', async () => {
    const before = binaryUploads;
    await expect(transport.request('missing', {})).rejects.toMatchObject({
      kind: 'machine_offline',
    });
    await expect(
      transport.request('paper', { nested: [{ cookie: 'fake' }] }),
    ).rejects.toMatchObject({ kind: 'credential_forbidden' });
    await expect(
      transport.request('paper', { value: 'overleaf_session2=fake' }),
    ).rejects.toMatchObject({ kind: 'credential_forbidden' });
    await expect(transport.request('paper', 'a'.repeat(16 * 1024 * 1024))).rejects.toMatchObject({
      kind: 'payload_too_large',
    });
    expect(binaryUploads).toBe(before);
  });

  test('compiles a real standalone worker and atomically deploys once for concurrent actions', async () => {
    const request = { path: "payload-marker ' $(touch injected)\n中文", generation: 1 };
    const results = await Promise.all([
      transport.request('paper', request),
      transport.request('paper', { generation: 2 }),
    ]);
    expect(results).toEqual([request, { generation: 2 }]);
    expect(binaryUploads).toBe(1);
    expect(readdirSync(root)).toHaveLength(1);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(existsSync(join(home, 'injected'))).toBe(false);
    expect(leaked).toBe(false);
  }, 60000);

  test('reads the complete base64 of a 10 MiB PDF through bounded chunks', async () => {
    const before = reads;
    const pdf = await transport.request<string>('paper', { action: 'pdf' });
    const bytes = Buffer.from(pdf, 'base64');
    expect(bytes.length).toBe(10 * 1024 * 1024);
    expect(bytes.subarray(0, 8).toString()).toBe('%PDF-1.7');
    expect(bytes.subarray(-5).toString()).toBe('%%EOF');
    expect(reads - before).toBe(4);
    expect(binaryUploads).toBe(1);
    expect(jobs()).toEqual([]);
  }, 30000);

  test('uploads a multi-part request and verifies the response digest and size limit', async () => {
    const body = 'a'.repeat(PART_BYTES);
    const result = await transport.request<{ body: string }>('paper', { body });
    expect(result.body === body).toBe(true);
    corruptRead = true;
    try {
      await expect(transport.request('paper', {})).rejects.toMatchObject({
        kind: 'transfer_failed',
        requiresReadback: true,
      });
    } finally {
      corruptRead = false;
    }
    await expect(transport.request('paper', { action: 'oversize' })).rejects.toMatchObject({
      kind: 'payload_too_large',
    });
    expect(jobs()).toEqual([]);
  }, 15000);

  test('preserves safe worker errors and blocks credentials on the execution machine', async () => {
    await expect(transport.request('paper', { action: 'error' })).rejects.toMatchObject({
      kind: 'permission_denied',
      message: 'Cannot edit',
    });
    await expect(transport.request('paper', { action: 'secret' })).rejects.toMatchObject({
      kind: 'credential_forbidden',
    });
    expect(leaked).toBe(false);
    expect(jobs()).toEqual([]);
  });

  test('lost reply requires readback and never repeats the action', async () => {
    failRead = true;
    const before = actions;
    try {
      await expect(transport.request('paper', {})).rejects.toMatchObject({
        kind: 'transfer_failed',
        requiresReadback: true,
        message: 'Paper execution machine unavailable.',
      });
    } finally {
      failRead = false;
    }
    expect(actions).toBe(before + 1);
    expect(jobs()).toEqual([]);
    expect(await transport.request('paper', { action: 'readback' })).toEqual({
      action: 'readback',
    });
  });

  test('revokes a superseded generation before executing staged input', async () => {
    const generation = new AbortController();
    onUpload = () => generation.abort();
    const before = actions;
    try {
      await expect(
        transport.request('paper', { generation: 3 }, generation.signal),
      ).rejects.toMatchObject({
        name: 'AbortError',
        requiresReadback: false,
      });
    } finally {
      onUpload = undefined;
    }
    expect(actions).toBe(before);
    expect(jobs()).toEqual([]);
  });

  test('blocks a machine replacement between upload and dispatch', async () => {
    const before = actions;
    onUpload = () => {
      machine.id = 'replacement';
    };
    try {
      await expect(transport.request('paper', {})).rejects.toMatchObject({
        kind: 'machine_changed',
        requiresReadback: false,
      });
    } finally {
      onUpload = undefined;
      machine.id = 'machine-1';
    }
    expect(actions).toBe(before);
    expect(jobs()).toEqual([]);
  });

  test('rejects symlinked staging directories, request parts and cached workers', async () => {
    await transport.request('paper', {});
    const backup = join(home, 'original');
    renameSync(root, backup);
    symlinkSync(backup, root);
    try {
      await expect(transport.request('paper', {})).rejects.toMatchObject({ kind: 'unsafe_path' });
    } finally {
      rmSync(root);
      renameSync(backup, root);
    }
    onUpload = (path) => {
      rmSync(path);
      symlinkSync(join(temp, 'mock.ts'), path);
    };
    try {
      await expect(transport.request('paper', {})).rejects.toMatchObject({ kind: 'unsafe_path' });
    } finally {
      onUpload = undefined;
    }
    const worker = join(root, readdirSync(root)[0]);
    renameSync(worker, backup);
    symlinkSync(backup, worker);
    try {
      await expect(transport.request('paper', {})).rejects.toMatchObject({ kind: 'unsafe_path' });
    } finally {
      rmSync(worker);
      renameSync(backup, worker);
    }
    expect(jobs()).toEqual([]);
  });

  test('recovers a packaged Server from a trusted prebuilt and reclaims stale jobs', async () => {
    await transport.request('paper', {});
    const unavailable = new PaperRemoteTransport(hc, {
      entry: join(temp, 'missing.ts'),
      tmpDir: temp,
      prebuiltDir: '',
    });
    try {
      await expect(unavailable.request('paper', {})).rejects.toThrow('MUHO_PAPER_WORKER_DIR');
    } finally {
      await unavailable.dispose();
    }
    const cached = join(root, readdirSync(root)[0]);
    const prebuilt = join(temp, `paper-worker-${process.platform}-${process.arch}`);
    symlinkSync(cached, prebuilt);
    const packaged = new PaperRemoteTransport(hc, { prebuiltDir: temp });
    const oldJob = join(root, 'job-00000000-0000-0000-0000-000000000001');
    mkdirSync(oldJob);
    utimesSync(oldJob, 1, 1);
    try {
      await expect(packaged.request('paper', {})).rejects.toMatchObject({
        kind: 'runtime_incompatible',
      });
      rmSync(prebuilt);
      copyFileSync(cached, prebuilt);
      expect(await packaged.request('paper', { generation: 4 })).toEqual({ generation: 4 });
      expect(binaryUploads).toBe(1);
      expect(jobs()).toEqual([]);
    } finally {
      await packaged.dispose();
    }
    await expect(packaged.request('paper', {})).rejects.toMatchObject({ name: 'AbortError' });
  }, 15000);

  test('cancellation terminates an active worker and rejects the old result', async () => {
    const generation = new AbortController();
    const task = transport.request('paper', { action: 'sleep' }, generation.signal);
    for (let i = 0; i < 120 && !existsSync(join(home, 'started')); i++) await Bun.sleep(25);
    generation.abort();
    await expect(task).rejects.toMatchObject({ name: 'AbortError', requiresReadback: true });
    expect(existsSync(join(home, 'started'))).toBe(true);
    expect(existsSync(join(home, 'published'))).toBe(false);
    expect(jobs()).toEqual([]);
  }, 10000);

  test('production worker authenticates, installs and checkpoints only in the remote home', async () => {
    const actual = new PaperRemoteTransport(hc, { tmpDir: temp, prebuiltDir: '' });
    const projectId = '1234567890abcdef12345678';
    const doc = { _id: 'rootDoc', name: 'main.tex' };
    const project = {
      _id: projectId,
      name: 'Test',
      rootDoc_id: doc._id,
      rootFolder: [{ _id: 'root', name: 'rootFolder', docs: [doc], fileRefs: [], folders: [] }],
    };
    const archive = new AdmZip();
    archive.addFile(doc.name, 'First draft');
    let reply = '';
    const testService = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (!req.headers.get('cookie')?.includes('only-for-target-fixture'))
          return new Response('', { status: 401 });
        const path = new URL(req.url).pathname;
        if (path === '/project')
          return new Response(
            '<meta name="ol-csrfToken" content="fixture"><meta name="ol-user_id" content="test">',
          );
        if (path === '/project/' + projectId)
          return new Response(`<meta name="ol-project" content='${JSON.stringify(project)}'>`);
        if (path.endsWith('/download/zip')) return new Response(new Uint8Array(archive.toBuffer()));
        if (path === '/socket.io/1/') {
          reply =
            '5:::' +
            JSON.stringify({
              name: 'joinProjectResponse',
              args: [{ project, permissionsLevel: 'owner' }],
            });
          return new Response('sid:60:60:xhr-polling');
        }
        if (path.endsWith('/xhr-polling/sid')) {
          if (req.method === 'GET') return new Response(reply);
          const ack = (await req.text()).match(/^5:(\d+)\+::.*joinDoc/);
          if (ack)
            reply =
              '6:::' + ack[1] + '+' + JSON.stringify([null, ['First draft'], 1, { ops: [] }, {}]);
          return new Response('1');
        }
        return new Response('', { status: 404 });
      },
    });
    const send = <T>(job: unknown) =>
      actual.request<T>('paper', { serverId: 'integration-test', job });
    try {
      const directory = await send<string>({ type: 'directory', directory: '~/research/paper' });
      expect(directory).toBe(join(home, 'research/paper'));
      await expect(
        send({ type: 'directory', directory: '~/research/../outside' }),
      ).rejects.toThrow();
      const file = defaultOlcliConfigPath(process.platform, home, {});
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(
        file,
        JSON.stringify({
          baseUrl: testService.url.origin,
          sessionCookie: 'only-for-target-fixture',
        }),
        { mode: 0o600 },
      );
      const projectUrl = testService.url.origin + '/project/' + projectId;
      const target = {
        id: 'test',
        binding: {
          projectUrl,
          directory,
          machine: 'paper',
          generation: 'one',
          nodeId: 'writer',
          state: 'ready',
          intervalMinutes: 15,
          autoSync: false,
        },
      };
      expect(await send({ type: 'verify', projectUrl })).toMatchObject({ name: 'Test' });
      expect(await send({ type: 'install', target })).toMatchObject({
        different: [],
        rootDoc: doc.name,
      });
      writeFileSync(join(directory, doc.name), 'Second draft');
      expect(
        await send({ type: 'action', target, action: { op: 'checkpoint', source: 'local' } }),
      ).toMatchObject({ changed: 1 });
      expect(await send({ type: 'action', target, action: { op: 'preview' } })).toMatchObject({
        files: [{ path: doc.name, kind: 'local' }],
      });
      expect(jobs()).toEqual([]);
    } finally {
      testService.stop(true);
      await actual.dispose();
    }
  }, 60000);
});
