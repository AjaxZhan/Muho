import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { HcRpcError, MockHcClient } from '@muho/hc-client';
import {
  MAX_DIR_ENTRIES,
  MAX_PREVIEW_TEXT_BYTES,
  MuhoDaemon,
  normalizeRelativeSubpath,
} from '../src/index.ts';

const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

async function createTestEnv() {
  const muhoHome = mkdtempSync(join(tmpdir(), 'muho-files-home-'));
  const workspaceDir = mkdtempSync(join(tmpdir(), 'muho-files-ws-'));
  const outsideDir = mkdtempSync(join(tmpdir(), 'muho-files-out-'));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome,
    hc,
    port: 0,
    enableBackgroundLoops: false,
  });
  const info = await daemon.start(0);
  const boot = await fetch(`${info.url}/api/auth/bootstrap?code=${info.bootstrapCode}`);
  const cookiePair = (boot.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  const headers = {
    Cookie: cookiePair,
    Origin: info.url,
    'Content-Type': 'application/json',
  };

  // Seed a mission with one local node and one remote node
  const createRes = await fetch(`${info.url}/api/ui/missions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mission: {
        version: 1,
        mission: {
          id: 'files-demo',
          name: 'Files Demo',
          background: 'Testing MissionFilesService',
        },
        nodes: [
          {
            id: 'dev',
            description: 'Local dev node',
            parent: null,
            hc: { machine: 'local', space: 'files-demo', tag: 'dev', address: null },
            workspace: { path: workspaceDir, isolation: 'none', description: 'Main repo' },
            agent: null,
          },
          {
            id: 'gpu',
            description: 'Remote gpu node',
            parent: 'dev',
            hc: { machine: 'gpu-box', space: 'files-demo', tag: 'gpu', address: null },
            workspace: { path: '/data/exp-repo', isolation: 'none', description: 'Remote exp repo' },
            agent: null,
          },
        ],
        shared: { dir: 'shared' },
      },
    }),
  });
  expect(createRes.status).toBe(201);

  return {
    muhoHome,
    workspaceDir,
    outsideDir,
    hc,
    daemon,
    info,
    headers,
    async cleanup() {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
      rmSync(workspaceDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    },
  };
}

describe('ADR-0012 MissionFilesService & /api/ui/missions/:id/files/*', () => {
  test('normalizeRelativeSubpath rejects traversal, absolute paths, and NUL bytes', () => {
    expect(normalizeRelativeSubpath('')).toBe('');
    expect(normalizeRelativeSubpath('.')).toBe('');
    expect(normalizeRelativeSubpath('./docs/./adr/')).toBe('docs/adr');
    expect(() => normalizeRelativeSubpath('../secret')).toThrow();
    expect(() => normalizeRelativeSubpath('docs/../../etc/passwd')).toThrow();
    expect(() => normalizeRelativeSubpath('/etc/passwd')).toThrow();
    expect(() => normalizeRelativeSubpath('~/secret')).toThrow();
    expect(() => normalizeRelativeSubpath('a\0b')).toThrow();
  });

  test('lists local node workspace and shared/, enforces hidden toggle, sorting, and sandbox boundaries', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      mkdirSync(join(env.workspaceDir, 'docs', 'adr'), { recursive: true });
      mkdirSync(join(env.workspaceDir, 'alpha-dir'), { recursive: true });
      writeFileSync(join(env.workspaceDir, 'README.md'), '# Hello\n\n中文内容测试\n');
      writeFileSync(join(env.workspaceDir, 'Makefile'), 'all:\n\techo ok\n');
      writeFileSync(join(env.workspaceDir, '.env'), 'SECRET=1\n');
      writeFileSync(join(env.workspaceDir, '.tmp.ignore'), 'temp');
      writeFileSync(join(env.workspaceDir, 'docs', 'adr', '0012.md'), '## ADR 0012\n');

      // Symlinks: one inside sandbox, one pointing outside, one broken
      writeFileSync(join(env.outsideDir, 'secret.txt'), 'top-secret');
      symlinkSync(join(env.workspaceDir, 'README.md'), join(env.workspaceDir, 'readme-link.md'));
      symlinkSync(join(env.outsideDir, 'secret.txt'), join(env.workspaceDir, 'escape.txt'));
      symlinkSync(join(env.workspaceDir, 'missing.txt'), join(env.workspaceDir, 'dangling.txt'));

      // 1) Auth isolation: unauthenticated 401, node token 403
      const unauth = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:dev`);
      expect(unauth.status).toBe(401);
      const nodeToken = env.daemon.auth.issueNodeToken('files-demo', 'dev');
      const nodeRes = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:dev`, {
        headers: { Authorization: `Bearer ${nodeToken}` },
      });
      expect(nodeRes.status).toBe(403);

      // 2) List root (hidden=0): dirs first, dotfiles & .tmp.* excluded
      const listRes = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:dev`, {
        headers: env.headers,
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        entries: Array<{ name: string; type: string; symlinkTargetKind?: string; readable: boolean }>;
        truncated: boolean;
      };
      expect(listJson.truncated).toBe(false);
      const names = listJson.entries.map((e) => e.name);
      expect(names).not.toContain('.env');
      expect(names).not.toContain('.tmp.ignore');
      // Dirs come before files
      expect(names.slice(0, 2)).toEqual(['alpha-dir', 'docs']);
      const escapeEntry = listJson.entries.find((e) => e.name === 'escape.txt');
      expect(escapeEntry?.type).toBe('symlink');
      expect(escapeEntry?.symlinkTargetKind).toBe('outside_root');
      expect(escapeEntry?.readable).toBe(false);
      const danglingEntry = listJson.entries.find((e) => e.name === 'dangling.txt');
      expect(danglingEntry?.symlinkTargetKind).toBe('broken');
      const internalLink = listJson.entries.find((e) => e.name === 'readme-link.md');
      expect(internalLink?.symlinkTargetKind).toBe('file');
      expect(internalLink?.readable).toBe(true);

      // 3) hidden=1 includes .env but still skips .tmp.*
      const hiddenRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/list?scope=node:dev&hidden=1`,
        { headers: env.headers },
      );
      const hiddenJson = (await hiddenRes.json()) as { entries: Array<{ name: string }> };
      expect(hiddenJson.entries.map((e) => e.name)).toContain('.env');
      expect(hiddenJson.entries.map((e) => e.name)).not.toContain('.tmp.ignore');

      // 4) Escape attempts strictly blocked
      const dotdotRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=${encodeURIComponent('../outside.txt')}`,
        { headers: env.headers },
      );
      expect(dotdotRes.status).toBe(400);

      const outsideSymlinkRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=escape.txt`,
        { headers: env.headers },
      );
      expect(outsideSymlinkRes.status).toBe(403);
      expect(((await outsideSymlinkRes.json()) as { error: { kind: string } }).error.kind).toBe(
        'symlink_outside_root',
      );

      const brokenSymlinkRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=dangling.txt`,
        { headers: env.headers },
      );
      expect(brokenSymlinkRes.status).toBe(404);

      // Internal symlink reads fine
      const internalRead = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=readme-link.md`,
        { headers: env.headers },
      );
      expect(internalRead.status).toBe(200);
      const internalBody = (await internalRead.json()) as {
        status: string;
        isMarkdown: boolean;
        content: string;
      };
      expect(internalBody.status).toBe('ok');
      expect(internalBody.isMarkdown).toBe(true);
      expect(internalBody.content).toContain('中文内容测试');

      // Extensionless text file reads fine
      const makeRead = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=Makefile`,
        { headers: env.headers },
      );
      expect(makeRead.status).toBe(200);
      const makeBody = (await makeRead.json()) as {
        status: string;
        isMarkdown: boolean;
        language: string;
        content: string;
      };
      expect(makeBody.status).toBe('ok');
      expect(makeBody.isMarkdown).toBe(false);
      expect(makeBody.language).toBe('makefile');
      expect(makeBody.content).toContain('echo ok');

      // 5) shared/ scope works directly
      const sharedDir = env.daemon.store.missionSharedDir('files-demo');
      writeFileSync(join(sharedDir, 'summary.md'), '# Shared Summary\n');
      const sharedList = await fetch(
        `${base}/api/ui/missions/files-demo/files/list?scope=shared`,
        { headers: env.headers },
      );
      expect(sharedList.status).toBe(200);
      const sharedJson = (await sharedList.json()) as { entries: Array<{ name: string }> };
      expect(sharedJson.entries.map((e) => e.name)).toContain('summary.md');
    } finally {
      await env.cleanup();
    }
  });

  test('short-circuits large files (>512 KiB), binary files, and serves sandboxed PNG raw-image', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      // Large text file > 512 KiB
      writeFileSync(join(env.workspaceDir, 'huge.log'), 'a'.repeat(MAX_PREVIEW_TEXT_BYTES + 128));
      // Binary file with NUL bytes
      writeFileSync(join(env.workspaceDir, 'model.bin'), Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02]));
      // Valid PNG image
      writeFileSync(join(env.workspaceDir, 'diagram.png'), VALID_PNG_BYTES);
      // Fake PNG (text with .png extension)
      writeFileSync(join(env.workspaceDir, 'fake.png'), 'not actually a png image');

      const hugeRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=huge.log`,
        { headers: env.headers },
      );
      expect(hugeRes.status).toBe(200);
      const hugeBody = (await hugeRes.json()) as {
        status: string;
        content?: string;
        size: number;
        maxPreviewBytes: number;
      };
      expect(hugeBody.status).toBe('too_large');
      expect(hugeBody.content).toBeUndefined();
      expect(hugeBody.size).toBe(MAX_PREVIEW_TEXT_BYTES + 128);
      expect(hugeBody.maxPreviewBytes).toBe(MAX_PREVIEW_TEXT_BYTES);

      const binRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=model.bin`,
        { headers: env.headers },
      );
      expect(binRes.status).toBe(200);
      const binBody = (await binRes.json()) as { status: string; content?: string };
      expect(binBody.status).toBe('binary');
      expect(binBody.content).toBeUndefined();

      const imgMetaRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=diagram.png`,
        { headers: env.headers },
      );
      expect(imgMetaRes.status).toBe(200);
      expect(((await imgMetaRes.json()) as { status: string }).status).toBe('image');

      const rawImgRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-image?scope=node:dev&path=diagram.png`,
        { headers: env.headers },
      );
      expect(rawImgRes.status).toBe(200);
      expect(rawImgRes.headers.get('content-type')).toBe('image/png');
      expect(rawImgRes.headers.get('x-content-type-options')).toBe('nosniff');

      const fakeImgRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-image?scope=node:dev&path=fake.png`,
        { headers: env.headers },
      );
      expect(fakeImgRes.status).toBe(415);
    } finally {
      await env.cleanup();
    }
  });

  test('truncates directory listing cleanly at MAX_DIR_ENTRIES (1000)', async () => {
    const env = await createTestEnv();
    try {
      const crowdedDir = join(env.workspaceDir, 'crowded');
      mkdirSync(crowdedDir, { recursive: true });
      for (let i = 0; i < MAX_DIR_ENTRIES + 12; i += 1) {
        writeFileSync(join(crowdedDir, `f-${String(i).padStart(4, '0')}.txt`), 'x');
      }
      const res = await fetch(
        `${env.info.url}/api/ui/missions/files-demo/files/list?scope=node:dev&path=crowded`,
        { headers: env.headers },
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        entries: unknown[];
        truncated: boolean;
        totalCount: number;
      };
      expect(json.truncated).toBe(true);
      expect(json.totalCount).toBe(MAX_DIR_ENTRIES + 12);
      expect(json.entries.length).toBe(MAX_DIR_ENTRIES);
    } finally {
      await env.cleanup();
    }
  });

  test('handles remote machine python3 JSON path, POSIX sh fallback, and machine_offline errors', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;

      // 1) Remote python3 JSON response for list & read
      env.hc.execHandler = async (params) => {
        expect(params.on).toBe('gpu-box');
        const modeArg = params.argv?.[params.argv.length - 1];
        if (modeArg === String(MAX_DIR_ENTRIES)) {
          const payload = JSON.stringify({
            ok: true,
            rootPath: '/data/exp-repo',
            path: '',
            entries: [
              { name: 'logs', path: 'logs', type: 'dir', size: 0, mtimeMs: 1000, readable: true },
              {
                name: 'report.md',
                path: 'report.md',
                type: 'file',
                size: 24,
                mtimeMs: 2000,
                readable: true,
              },
            ],
            truncated: false,
            totalCount: 2,
          });
          return {
            code: 0,
            signal: null,
            stdout: Buffer.from(payload, 'utf8').toString('base64'),
            stderr: '',
            truncated: false,
            timed_out: false,
            ms: 5,
          };
        }
        const readPayload = JSON.stringify({
          ok: true,
          status: 'bytes',
          absPath: '/data/exp-repo/report.md',
          size: 16,
          mtimeMs: 2000,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          dataBase64: Buffer.from('# GPU Report\nOK\n', 'utf8').toString('base64'),
        });
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(readPayload, 'utf8').toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 5,
        };
      };

      const remoteListRes = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:gpu`, {
        headers: env.headers,
      });
      expect(remoteListRes.status).toBe(200);
      const remoteList = (await remoteListRes.json()) as {
        machine: string;
        entries: Array<{ name: string }>;
      };
      expect(remoteList.machine).toBe('gpu-box');
      expect(remoteList.entries.map((e) => e.name)).toEqual(['logs', 'report.md']);

      const remoteReadRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=report.md`,
        { headers: env.headers },
      );
      expect(remoteReadRes.status).toBe(200);
      const remoteRead = (await remoteReadRes.json()) as {
        status: string;
        isMarkdown: boolean;
        content: string;
      };
      expect(remoteRead.status).toBe('ok');
      expect(remoteRead.isMarkdown).toBe(true);
      expect(remoteRead.content).toContain('# GPU Report');

      // 2) POSIX sh fallback path when remote lacks python3
      env.hc.execHandler = async () => ({
        code: 0,
        signal: null,
        stdout: Buffer.from(
          [
            '---SH-FALLBACK---',
            'ROOT\t/data/exp-repo',
            'D\t-\t0\t1\tsrc',
            'F\t-\t42\t1\tnotes.txt',
            'L\toutside_root\t0\t0\tbad-link',
          ].join('\n'),
          'utf8',
        ).toString('base64'),
        stderr: '',
        truncated: false,
        timed_out: false,
        ms: 5,
      });
      const shListRes = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:gpu`, {
        headers: env.headers,
      });
      expect(shListRes.status).toBe(200);
      const shList = (await shListRes.json()) as {
        entries: Array<{ name: string; symlinkTargetKind?: string }>;
      };
      expect(shList.entries.map((e) => e.name)).toEqual(['src', 'bad-link', 'notes.txt']);
      expect(shList.entries.find((e) => e.name === 'bad-link')?.symlinkTargetKind).toBe('outside_root');

      // 3) Machine offline maps cleanly to 503 machine_offline
      env.hc.execHandler = async () => {
        throw new HcRpcError({ code: -32000, kind: 'unavailable', message: 'gpu-box offline' });
      };
      const offlineRes = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:gpu`, {
        headers: env.headers,
      });
      expect(offlineRes.status).toBe(503);
      expect(((await offlineRes.json()) as { error: { kind: string } }).error.kind).toBe(
        'machine_offline',
      );

      // 4) Real shell execution test of the remote python3 wrapper against a real directory
      mkdirSync(join(env.workspaceDir, 'remote-sub'), { recursive: true });
      writeFileSync(join(env.workspaceDir, 'remote-sub', 'hello 世界.md'), '# Remote Title\nline 2\n');
      writeFileSync(join(env.outsideDir, 'out.txt'), 'nope');
      symlinkSync(join(env.outsideDir, 'out.txt'), join(env.workspaceDir, 'remote-escape.txt'));

      env.hc.execHandler = async (params) => {
        const argv = params.argv ?? [];
        // Rewrite the remote root arg to our real temp workspaceDir so we execute the exact generated script
        const rewrittenArgv = argv.map((a) => (a === '/data/exp-repo' ? env.workspaceDir : a));
        const proc = Bun.spawn(rewrittenArgv, { stdout: 'pipe', stderr: 'pipe' });
        const [outBuf, errBuf, code] = await Promise.all([
          new Response(proc.stdout).arrayBuffer(),
          new Response(proc.stderr).arrayBuffer(),
          proc.exited,
        ]);
        return {
          code,
          signal: null,
          stdout: Buffer.from(outBuf).toString('base64'),
          stderr: Buffer.from(errBuf).toString('base64'),
          truncated: false,
          timed_out: false,
          ms: 10,
        };
      };

      const realRemoteList = await fetch(`${base}/api/ui/missions/files-demo/files/list?scope=node:gpu`, {
        headers: env.headers,
      });
      expect(realRemoteList.status).toBe(200);
      const realRemoteListJson = (await realRemoteList.json()) as {
        entries: Array<{ name: string; symlinkTargetKind?: string }>;
      };
      expect(realRemoteListJson.entries.some((e) => e.name === 'remote-sub')).toBe(true);
      expect(
        realRemoteListJson.entries.find((e) => e.name === 'remote-escape.txt')?.symlinkTargetKind,
      ).toBe('outside_root');

      const realRemoteRead = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=${encodeURIComponent('remote-sub/hello 世界.md')}`,
        { headers: env.headers },
      );
      expect(realRemoteRead.status).toBe(200);
      const realRemoteReadJson = (await realRemoteRead.json()) as {
        status: string;
        isMarkdown: boolean;
        content: string;
      };
      expect(realRemoteReadJson.status).toBe('ok');
      expect(realRemoteReadJson.isMarkdown).toBe(true);
      expect(realRemoteReadJson.content).toContain('# Remote Title');

      const drawing = JSON.stringify({
        type: 'excalidraw',
        elements: [],
        files: { image: { dataURL: 'data:image/png;base64,' + 'A'.repeat(600 * 1024) } },
      });
      writeFileSync(join(env.workspaceDir, '图 1.excalidraw'), drawing);
      const readDrawing = async () => {
        const res = await fetch(
          `${base}/api/ui/missions/files-demo/files/raw-excalidraw?scope=node:gpu&path=图%201.excalidraw`,
          { headers: env.headers },
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as { content: string; machine: string };
        expect(data.machine).toBe('gpu-box');
        expect(data.content).toBe(drawing);
      };
      await readDrawing();

      const bigPng = new Uint8Array(730 * 1024);
      bigPng.set(VALID_PNG_BYTES);
      bigPng[bigPng.length - 1] = 42;
      writeFileSync(join(env.workspaceDir, 'big-diagram.png'), bigPng);
      const readOriginalImage = async () => {
        const res = await fetch(
          `${base}/api/ui/missions/files-demo/files/raw-image?scope=node:gpu&path=big-diagram.png`,
          { headers: env.headers },
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/png');
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(bigPng);
      };
      await readOriginalImage();

      const realRemoteEscape = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=remote-escape.txt`,
        { headers: env.headers },
      );
      expect(realRemoteEscape.status).toBe(403);
      expect(((await realRemoteEscape.json()) as { error: { kind: string } }).error.kind).toBe(
        'symlink_outside_root',
      );

      // 5) Real POSIX sh fallback execution with python3 & realpath stripped from PATH (P0-1 & P2-1 regression)
      const restrictedBin = mkdtempSync(join(tmpdir(), 'muho-posix-bin-'));
      try {
        const neededTools = [
          'sh',
          'dirname',
          'basename',
          'cut',
          'tr',
          'base64',
          'dd',
          'ls',
          'awk',
          'stat',
          'readlink',
        ];
        for (const tool of neededTools) {
          const found = Bun.which(tool);
          if (found) symlinkSync(found, join(restrictedBin, tool));
        }

        writeFileSync(
          join(env.workspaceDir, 'big-log.txt'),
          'x'.repeat(MAX_PREVIEW_TEXT_BYTES + 256),
        );

        env.hc.execHandler = async (params) => {
          const argv = params.argv ?? [];
          const rewrittenArgv = argv.map((a) => (a === '/data/exp-repo' ? env.workspaceDir : a));
          const proc = Bun.spawn(rewrittenArgv, {
            stdout: 'pipe',
            stderr: 'pipe',
            env: { PATH: restrictedBin, HOME: env.workspaceDir },
          });
          const [outBuf, errBuf, code] = await Promise.all([
            new Response(proc.stdout).arrayBuffer(),
            new Response(proc.stderr).arrayBuffer(),
            proc.exited,
          ]);
          return {
            code,
            signal: null,
            stdout: Buffer.from(outBuf).toString('base64'),
            stderr: Buffer.from(errBuf).toString('base64'),
            truncated: false,
            timed_out: false,
            ms: 10,
          };
        };

        const shRealListRes = await fetch(
          `${base}/api/ui/missions/files-demo/files/list?scope=node:gpu`,
          { headers: env.headers },
        );
        expect(shRealListRes.status).toBe(200);
        const shRealListJson = (await shRealListRes.json()) as {
          entries: Array<{ name: string; symlinkTargetKind?: string; readable: boolean }>;
        };
        const shEscapeEntry = shRealListJson.entries.find((e) => e.name === 'remote-escape.txt');
        expect(shEscapeEntry?.symlinkTargetKind).toBe('outside_root');
        expect(shEscapeEntry?.readable).toBe(false);
        await readDrawing();

        const shEscapeReadRes = await fetch(
          `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=remote-escape.txt`,
          { headers: env.headers },
        );
        expect(shEscapeReadRes.status).toBe(403);
        expect(((await shEscapeReadRes.json()) as { error: { kind: string } }).error.kind).toBe(
          'symlink_outside_root',
        );

        const shBigPngRes = await fetch(
          `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=big-diagram.png`,
          { headers: env.headers },
        );
        expect(shBigPngRes.status).toBe(200);
        expect(((await shBigPngRes.json()) as { status: string }).status).toBe('image');
        await readOriginalImage();

        const shBigTxtRes = await fetch(
          `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=big-log.txt`,
          { headers: env.headers },
        );
        expect(shBigTxtRes.status).toBe(200);
        expect(((await shBigTxtRes.json()) as { status: string }).status).toBe('too_large');

        // Fail-closed test: remove readlink as well -> symlink read MUST still be rejected with 403
        rmSync(join(restrictedBin, 'readlink'), { force: true });
        const shFailClosedRes = await fetch(
          `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&path=remote-escape.txt`,
          { headers: env.headers },
        );
        expect(shFailClosedRes.status).toBe(403);
        expect(((await shFailClosedRes.json()) as { error: { kind: string } }).error.kind).toBe(
          'symlink_outside_root',
        );
      } finally {
        rmSync(restrictedBin, { recursive: true, force: true });
      }

      // 6) Local non-regular file (FIFO named pipe) is rejected without blocking event loop (P1-4)
      const mkfifoBin = Bun.which('mkfifo');
      if (mkfifoBin) {
        const fifoPath = join(env.workspaceDir, 'test.fifo');
        const mkProc = Bun.spawnSync([mkfifoBin, fifoPath]);
        if (mkProc.exitCode === 0) {
          const fifoRes = await fetch(
            `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=test.fifo`,
            { headers: env.headers },
          );
          expect(fifoRes.status).toBe(415);
        }
      }
    } finally {
      await env.cleanup();
    }
  });

  test('supports explicit single-file external_path read & raw-image without relaxing directory listing sandbox', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      const extMdPath = join(env.outsideDir, 'agent-plan.md');
      const extPngPath = join(env.outsideDir, 'chart.png');
      const extLargePath = join(env.outsideDir, 'huge.log');
      writeFileSync(extMdPath, '# External Plan\n\n![chart](./chart.png)\n');
      writeFileSync(extPngPath, VALID_PNG_BYTES);
      writeFileSync(extLargePath, 'z'.repeat(MAX_PREVIEW_TEXT_BYTES + 64));

      // 1) Reading external Markdown file succeeds and marks isExternal: true
      const extReadRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&external_path=${encodeURIComponent(extMdPath)}`,
        { headers: env.headers },
      );
      expect(extReadRes.status).toBe(200);
      const extRead = (await extReadRes.json()) as {
        status: string;
        isExternal: boolean;
        isMarkdown: boolean;
        content: string;
      };
      expect(extRead.status).toBe('ok');
      expect(extRead.isExternal).toBe(true);
      expect(extRead.isMarkdown).toBe(true);
      expect(extRead.content).toContain('# External Plan');

      // 2) External relative image resolves via external_path on raw-image
      const extImgRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-image?scope=node:dev&external_path=${encodeURIComponent(extPngPath)}`,
        { headers: env.headers },
      );
      expect(extImgRes.status).toBe(200);
      expect(extImgRes.headers.get('content-type')).toBe('image/png');
      expect(extImgRes.headers.get('x-content-type-options')).toBe('nosniff');

      // 3) External directory is strictly rejected (400 is_a_directory) — no directory browsing
      const extDirRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&external_path=${encodeURIComponent(env.outsideDir)}`,
        { headers: env.headers },
      );
      expect(extDirRes.status).toBe(400);
      expect(((await extDirRes.json()) as { error: { kind: string } }).error.kind).toBe(
        'is_a_directory',
      );

      // 4) Relative path passed as external_path is rejected (400 invalid_path)
      const extRelRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&external_path=relative.md`,
        { headers: env.headers },
      );
      expect(extRelRes.status).toBe(400);

      // 5) Large external file still short-circuits (>512 KiB)
      const extHugeRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&external_path=${encodeURIComponent(extLargePath)}`,
        { headers: env.headers },
      );
      expect(extHugeRes.status).toBe(200);
      expect(((await extHugeRes.json()) as { status: string }).status).toBe('too_large');

      // 6) Remote external_path via real python3 script execution works cleanly
      env.hc.execHandler = async (params) => {
        const proc = Bun.spawn(params.argv ?? [], { stdout: 'pipe', stderr: 'pipe' });
        const [outBuf, errBuf, code] = await Promise.all([
          new Response(proc.stdout).arrayBuffer(),
          new Response(proc.stderr).arrayBuffer(),
          proc.exited,
        ]);
        return {
          code,
          signal: null,
          stdout: Buffer.from(outBuf).toString('base64'),
          stderr: Buffer.from(errBuf).toString('base64'),
          truncated: false,
          timed_out: false,
          ms: 10,
        };
      };
      const remoteExtRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:gpu&external_path=${encodeURIComponent(extMdPath)}`,
        { headers: env.headers },
      );
      expect(remoteExtRes.status).toBe(200);
      const remoteExtJson = (await remoteExtRes.json()) as {
        status: string;
        isExternal: boolean;
        content: string;
      };
      expect(remoteExtJson.status).toBe('ok');
      expect(remoteExtJson.isExternal).toBe(true);
      expect(remoteExtJson.content).toContain('# External Plan');
    } finally {
      await env.cleanup();
    }
  });

  test('terminal attachments bind to the node machine and isolate each binary upload', async () => {
    const env = await createTestEnv();
    const url = `${env.info.url}/api/ui/missions/files-demo/nodes/dev/attachments`;
    const headers = {
      ...env.headers,
      'Content-Type': 'application/octet-stream',
      'X-Muho-Filename': encodeURIComponent('测试 $(ls).pdf'),
      'X-Muho-Machine': 'local',
    };
    const body = Uint8Array.of(0, 255, 42);
    const upload = (extra = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body });
    const dirs = new Set<string>();
    try {
      const token = env.daemon.auth.issueNodeToken('files-demo', 'dev');
      expect((await upload({ Authorization: `Bearer ${token}` })).status).toBe(403);
      expect((await upload({ 'X-Muho-Machine': 'gpu-box' })).status).toBe(409);
      expect((await upload({ 'X-Muho-Address': 'stale' })).status).toBe(409);
      for (const name of ['../a', 'a\\b', 'hello\r.txt', '.', '..']) {
        expect((await upload({ 'X-Muho-Filename': encodeURIComponent(name) })).status).toBe(400);
      }
      for (const res of await Promise.all([upload(), upload()])) {
        expect(res.status).toBe(201);
        const saved = (await res.json()) as { machine: string; path: string; bytes: number };
        expect(saved.machine).toBe('local');
        expect(saved.bytes).toBe(body.length);
        expect(saved.path).toMatch(/muho-attach-\w+[/\\]file-测试_ls_\.pdf$/);
        dirs.add(dirname(saved.path));
        expect(new Uint8Array(readFileSync(saved.path))).toEqual(body);
        if (process.platform !== 'win32') {
          expect(statSync(saved.path).mode & 0o777).toBe(0o600);
          expect(statSync(dirname(saved.path)).mode & 0o777).toBe(0o700);
        }
      }
      expect(dirs.size).toBe(2);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(16 * 1024 * 1024));
          controller.enqueue(body);
          controller.close();
        },
      });
      expect((await fetch(url, { method: 'POST', headers, body: stream })).status).toBe(413);
    } finally {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
      await env.cleanup();
    }
  });

  test('remote attachments stage through hc and reject unexpected temporary directories', async () => {
    const env = await createTestEnv();
    const url = `${env.info.url}/api/ui/missions/files-demo/nodes/gpu/attachments`;
    const upload = () => fetch(url, {
      method: 'POST',
      headers: {
        ...env.headers,
        'Content-Type': 'application/octet-stream',
        'X-Muho-Filename': 'demo.txt',
        'X-Muho-Machine': 'gpu-box',
      },
      body: 'hello',
    });
    try {
      let dir = '/tmp/muho-attach-0123456789';
      let writes = 0;
      env.hc.execHandler = async ({ on, argv }) => {
        expect(on).toBe('gpu-box');
        const create = argv?.[2]?.includes('mktemp');
        if (!create) {
          const staging = argv?.[4] ?? '';
          expect(staging).toMatch(/^\/tmp\/muho-attach-0123456789\/\.upload-[a-f0-9]+$/);
          expect((await env.hc.fileRead({ on, path: staging })).text).toBe('hello');
          expect(argv?.slice(5)).toEqual([`${dir}/file-demo.txt`, '5']);
          writes++;
        }
        return {
          code: 0, signal: null, timed_out: false, truncated: false, ms: 1, stderr: '',
          stdout: create ? Buffer.from(dir).toString('base64') : '',
        };
      };
      const response = await upload();
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        ok: true, machine: 'gpu-box', bytes: 5, path: `${dir}/file-demo.txt`,
      });
      dir = '/tmp/muho-attach-0123456789/../other';
      expect((await upload()).status).toBe(500);
      expect(writes).toBe(1);
    } finally {
      await env.cleanup();
    }
  });

  test('POST /api/ui/missions/:id/nodes/:nid/paste-image saves PNG locally and via hc.fileWrite remotely with strict validation', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      const { existsSync, readFileSync } = await import('node:fs');

      // 1) Local node binary upload succeeds and writes atomic 0600 file
      const localRes = await fetch(`${base}/api/ui/missions/files-demo/nodes/dev/paste-image`, {
        method: 'POST',
        headers: {
          Cookie: env.headers.Cookie,
          Origin: env.headers.Origin,
          'Content-Type': 'image/png',
        },
        body: VALID_PNG_BYTES,
      });
      expect(localRes.status).toBe(200);
      const localJson = (await localRes.json()) as {
        ok: boolean;
        path: string;
        machine: string;
        mime: string;
        bytes: number;
      };
      expect(localJson.ok).toBe(true);
      expect(localJson.machine).toBe('local');
      expect(localJson.mime).toBe('image/png');
      expect(localJson.bytes).toBe(VALID_PNG_BYTES.length);
      expect(existsSync(localJson.path)).toBe(true);
      expect(new Uint8Array(readFileSync(localJson.path))).toEqual(VALID_PNG_BYTES);
      rmSync(localJson.path, { force: true });

      // 2) Rejects non-image payload with 415
      const badRes = await fetch(`${base}/api/ui/missions/files-demo/nodes/dev/paste-image`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({ dataBase64: Buffer.from('plain text').toString('base64') }),
      });
      expect(badRes.status).toBe(415);

      // 3) Managed Node token cannot call paste-image (403)
      const nodeToken = env.daemon.auth.issueNodeToken('files-demo', 'dev');
      const nodeRes = await fetch(`${base}/api/ui/missions/files-demo/nodes/dev/paste-image`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${nodeToken}`, 'Content-Type': 'image/png' },
        body: VALID_PNG_BYTES,
      });
      expect(nodeRes.status).toBe(403);

      // 4) Remote node JSON base64 upload creates per-UID /tmp/muho-paste-<uid> and writes via hc.fileWrite
      env.hc.execHandler = async (params) => {
        expect(params.on).toBe('gpu-box');
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from('/tmp/muho-paste-1000', 'utf8').toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 3,
        };
      };
      const remoteRes = await fetch(`${base}/api/ui/missions/files-demo/nodes/gpu/paste-image`, {
        method: 'POST',
        headers: env.headers,
        body: JSON.stringify({ dataBase64: Buffer.from(VALID_PNG_BYTES).toString('base64') }),
      });
      expect(remoteRes.status).toBe(200);
      const remoteJson = (await remoteRes.json()) as {
        ok: boolean;
        path: string;
        machine: string;
        mime: string;
        bytes: number;
      };
      expect(remoteJson.ok).toBe(true);
      expect(remoteJson.machine).toBe('gpu-box');
      expect(remoteJson.path.startsWith('/tmp/muho-paste-1000/muho-paste-')).toBe(true);
      expect(remoteJson.path.endsWith('.png')).toBe(true);
      expect(remoteJson.bytes).toBe(VALID_PNG_BYTES.length);

      // 5) Chunked streaming upload exceeding 16 MiB without Content-Length is rejected with 413 (P1-2)
      let pushed = 0;
      const oversizedStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pushed >= 17 * 1024 * 1024) {
            controller.close();
            return;
          }
          const chunk = new Uint8Array(1024 * 1024);
          if (pushed === 0) chunk.set(VALID_PNG_BYTES, 0);
          pushed += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
      const chunkedRes = await fetch(`${base}/api/ui/missions/files-demo/nodes/dev/paste-image`, {
        method: 'POST',
        headers: {
          Cookie: env.headers.Cookie,
          Origin: env.headers.Origin,
          'Content-Type': 'image/png',
        },
        body: oversizedStream,
      });
      expect(chunkedRes.status).toBe(413);
    } finally {
      await env.cleanup();
    }
  });

  test('raw-html endpoint serves >512KiB HTML up to 16MiB as JSON (never text/html), blocks non-HTML & traversal', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      // Write a ~700 KiB HTML diagram (exceeds 512 KiB code preview cap, well under 16 MiB HTML preview cap)
      const bigHtml = `<!doctype html><html><head><title>Diagram</title></head><body><div>${'x'.repeat(700 * 1024)}</div></body></html>`;
      writeFileSync(join(env.workspaceDir, 'diagram.html'), bigHtml);
      const extHtmlPath = join(env.outsideDir, 'external-report.html');
      writeFileSync(extHtmlPath, '<!doctype html><html><body><h1>External Report</h1></body></html>');

      // 1) Normal /files/read flags >512KiB HTML as too_large
      const readRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=diagram.html`,
        { headers: env.headers },
      );
      expect(readRes.status).toBe(200);
      const readJson = (await readRes.json()) as { status: string; size: number };
      expect(readJson.status).toBe('too_large');
      expect(readJson.size).toBeGreaterThan(512 * 1024);

      // 2) /files/raw-html returns the full HTML safely wrapped in application/json + nosniff
      const htmlRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-html?scope=node:dev&path=diagram.html`,
        { headers: env.headers },
      );
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-type')).toContain('application/json');
      expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
      const htmlJson = (await htmlRes.json()) as {
        html: string;
        name: string;
        size: number;
        machine: string;
      };
      expect(htmlJson.name).toBe('diagram.html');
      expect(htmlJson.machine).toBe('local');
      expect(htmlJson.html.length).toBe(bigHtml.length);

      // 3) External single-file HTML works via external_path
      const extRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-html?scope=node:dev&external_path=${encodeURIComponent(extHtmlPath)}`,
        { headers: env.headers },
      );
      expect(extRes.status).toBe(200);
      const extJson = (await extRes.json()) as { html: string; name: string };
      expect(extJson.name).toBe('external-report.html');
      expect(extJson.html).toContain('External Report');

      // 4) Non-HTML extension is rejected with 415
      const nonHtmlRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-html?scope=node:dev&path=README.md`,
        { headers: env.headers },
      );
      expect(nonHtmlRes.status).toBe(415);

      // 5) Path traversal is rejected with 400
      const traversalRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/raw-html?scope=node:dev&path=../outside/external-report.html`,
        { headers: env.headers },
      );
      expect(traversalRes.status).toBe(400);
    } finally {
      await env.cleanup();
    }
  });

  test('raw-excalidraw checks scene format, size, scope and explicit external files', async () => {
    const env = await createTestEnv();
    try {
      const url = `${env.info.url}/api/ui/missions/files-demo/files/raw-excalidraw?scope=node:dev`;
      const read = (path: string) =>
        fetch(`${url}&path=${encodeURIComponent(path)}`, { headers: env.headers });
      const drawing = '{"type":"excalidraw","elements":[],"files":{}}';
      const external = join(env.outsideDir, 'diagram.excalidraw');
      writeFileSync(external, drawing);
      symlinkSync(external, join(env.workspaceDir, 'link.excalidraw'));
      writeFileSync(join(env.workspaceDir, 'diagram.excalidraw.json'), drawing);
      writeFileSync(join(env.workspaceDir, 'bad.excalidraw'), '{"type":"other","elements":[]}');
      writeFileSync(join(env.workspaceDir, 'huge.excalidraw'), Buffer.alloc(16 * 1024 * 1024 + 1));
      expect((await fetch(`${url}&path=diagram.excalidraw.json`)).status).toBe(401);
      expect((await read('bad.excalidraw')).status).toBe(415);
      expect((await read('diagram.json')).status).toBe(415);
      expect((await read('huge.excalidraw')).status).toBe(413);
      expect((await read('../outside.excalidraw')).status).toBe(400);
      expect((await read('link.excalidraw')).status).toBe(403);
      const res = await read('diagram.excalidraw.json');
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await res.json()).toMatchObject({ content: drawing, machine: 'local' });
      const ext = await fetch(`${url}&external_path=${encodeURIComponent(external)}`, {
        headers: env.headers,
      });
      expect(await ext.json()).toMatchObject({ content: drawing, name: 'diagram.excalidraw' });
    } finally {
      await env.cleanup();
    }
  });

  test('files/read supports ETag / 304 Not Modified and gzip compression for large payloads', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      const bodyV1 = `# Long Doc\n\n${'alpha beta gamma delta\n'.repeat(300)}`;
      const filePath = join(env.workspaceDir, 'long-doc.md');
      writeFileSync(filePath, bodyV1);

      // 1) Initial request returns 200 with ETag and gzip encoding when accepted
      const res1 = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=long-doc.md`,
        { headers: { ...env.headers, 'Accept-Encoding': 'gzip' } },
      );
      expect(res1.status).toBe(200);
      const etag1 = res1.headers.get('etag');
      expect(etag1).toBeTruthy();
      expect(res1.headers.get('cache-control')).toBe('private, no-cache');
      const data1 = (await res1.json()) as { status: string; content?: string };
      expect(data1.status).toBe('ok');
      expect(data1.content).toBe(bodyV1);

      // 2) Conditional request with matching ETag returns 304 with empty body
      const res304 = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=long-doc.md`,
        { headers: { ...env.headers, 'If-None-Match': etag1! } },
      );
      expect(res304.status).toBe(304);
      expect(res304.headers.get('etag')).toBe(etag1);
      expect(await res304.text()).toBe('');

      // 3) Modifying the file changes size/mtime -> ETag changes and returns 200 with fresh content
      const bodyV2 = `${bodyV1}\n## Appendix\nUpdated!\n`;
      writeFileSync(filePath, bodyV2);
      const res2 = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=long-doc.md`,
        { headers: { ...env.headers, 'If-None-Match': etag1! } },
      );
      expect(res2.status).toBe(200);
      const etag2 = res2.headers.get('etag');
      expect(etag2).toBeTruthy();
      expect(etag2).not.toBe(etag1);
      const data2 = (await res2.json()) as { content?: string };
      expect(data2.content).toBe(bodyV2);

      // 4) External file also supports ETag / 304
      const extPath = join(env.outsideDir, 'ext-note.md');
      writeFileSync(extPath, '# External Note\nhello\n');
      const extRes1 = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&external_path=${encodeURIComponent(extPath)}`,
        { headers: env.headers },
      );
      expect(extRes1.status).toBe(200);
      const extEtag = extRes1.headers.get('etag');
      expect(extEtag).toBeTruthy();
      const extRes304 = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&external_path=${encodeURIComponent(extPath)}`,
        { headers: { ...env.headers, 'If-None-Match': extEtag! } },
      );
      expect(extRes304.status).toBe(304);
    } finally {
      await env.cleanup();
    }
  });

  test('downloads sandbox, external, and remote files as binary attachments while enforcing sandbox and safety rules', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;
      const sharedDir = join(env.muhoHome, 'missions', 'files-demo', 'shared');

      // 1) Local binary PDF with Chinese filename in shared/
      const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0xff, 0xfe]);
      const pdfName = '深圳中考化学贯通复习讲义.pdf';
      mkdirSync(join(sharedDir, 'output'), { recursive: true });
      writeFileSync(join(sharedDir, 'output', pdfName), pdfBytes);

      const dlRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=shared&path=${encodeURIComponent(`output/${pdfName}`)}`,
        { headers: env.headers },
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('content-type')).toBe('application/octet-stream');
      expect(dlRes.headers.get('cache-control')).toBe('no-store');
      expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(decodeURIComponent(dlRes.headers.get('x-muho-filename') ?? '')).toBe(pdfName);
      expect(dlRes.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent(pdfName)}`);
      const downloadedBuf = Buffer.from(await dlRes.arrayBuffer());
      expect(downloadedBuf.equals(pdfBytes)).toBe(true);
      expect(dlRes.headers.get('accept-ranges')).toBe('bytes');
      expect(dlRes.headers.get('x-muho-total-size')).toBe(String(pdfBytes.length));

      // 1b) HTTP Range 206 chunked download + 416 out-of-bounds
      const part1 = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=shared&path=${encodeURIComponent(`output/${pdfName}`)}`,
        { headers: { ...env.headers, Range: 'bytes=0-3' } },
      );
      expect(part1.status).toBe(206);
      expect(part1.headers.get('content-range')).toBe(`bytes 0-3/${pdfBytes.length}`);
      expect(Buffer.from(await part1.arrayBuffer()).equals(pdfBytes.subarray(0, 4))).toBe(true);

      const part2 = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=shared&path=${encodeURIComponent(`output/${pdfName}`)}`,
        { headers: { ...env.headers, Range: 'bytes=4-9999' } },
      );
      expect(part2.status).toBe(206);
      expect(part2.headers.get('content-range')).toBe(
        `bytes 4-${pdfBytes.length - 1}/${pdfBytes.length}`,
      );
      expect(Buffer.from(await part2.arrayBuffer()).equals(pdfBytes.subarray(4))).toBe(true);

      const badRange = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=shared&path=${encodeURIComponent(`output/${pdfName}`)}`,
        { headers: { ...env.headers, Range: 'bytes=999-1000' } },
      );
      expect(badRange.status).toBe(416);

      // 2) Single external file download
      const extFile = join(env.outsideDir, 'export.bin');
      writeFileSync(extFile, Buffer.from([1, 2, 3, 4, 5]));
      const extDl = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=node:dev&external_path=${encodeURIComponent(extFile)}`,
        { headers: env.headers },
      );
      expect(extDl.status).toBe(200);
      expect(Buffer.from(await extDl.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4, 5]));

      // 3) Rejects directory, path traversal, and escaping symlink
      const dirRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=shared&path=output`,
        { headers: env.headers },
      );
      expect(dirRes.status).toBe(400);

      const escapeRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=shared&path=${encodeURIComponent('../mission.yaml')}`,
        { headers: env.headers },
      );
      expect(escapeRes.status).toBe(400);

      symlinkSync(extFile, join(env.workspaceDir, 'leak.bin'));
      const symlinkRes = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=node:dev&path=leak.bin`,
        { headers: env.headers },
      );
      expect(symlinkRes.status).toBe(403);

      // 4) Remote hc execution machine download returns raw binary bytes
      const remotePayload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]);
      env.hc.machineExec = async () => ({
        code: 0,
        signal: null,
        ms: 5,
        timed_out: false,
        truncated: false,
        stdout: Buffer.from(
          JSON.stringify({
            ok: true,
            absPath: '/data/remote/archive.zip',
            size: remotePayload.length,
            dataBase64: remotePayload.toString('base64'),
          }),
        ).toString('base64'),
        stderr: '',
      });
      const remoteDl = await fetch(
        `${base}/api/ui/missions/files-demo/files/download?scope=node:gpu&path=archive.zip`,
        { headers: env.headers },
      );
      expect(remoteDl.status).toBe(200);
      expect(decodeURIComponent(remoteDl.headers.get('x-muho-filename') ?? '')).toBe('archive.zip');
      expect(Buffer.from(await remoteDl.arrayBuffer()).equals(remotePayload)).toBe(true);
    } finally {
      await env.cleanup();
    }
  });

  test('PUT /api/ui/missions/:id/files/write atomically saves local & remote text files with conflict protection and sandbox enforcement', async () => {
    const env = await createTestEnv();
    try {
      const base = env.info.url;

      // 1) Local node file write preserves executable permissions and updates content atomically
      const scriptPath = join(env.workspaceDir, 'run.sh');
      writeFileSync(scriptPath, '#!/bin/sh\necho old\n', { mode: 0o755 });
      const read1 = await fetch(
        `${base}/api/ui/missions/files-demo/files/read?scope=node:dev&path=run.sh`,
        { headers: env.headers },
      );
      expect(read1.status).toBe(200);
      const read1Body = (await read1.json()) as { mtimeMs: number; content: string };
      expect(read1Body.content).toContain('echo old');

      const write1 = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({
          scope: 'node:dev',
          path: 'run.sh',
          content: '#!/bin/sh\necho updated\n',
          expectedMtimeMs: read1Body.mtimeMs,
        }),
      });
      expect(write1.status).toBe(200);
      const write1Body = (await write1.json()) as {
        size: number;
        mtimeMs: number;
        lineCount: number;
        etag?: string;
      };
      expect(readFileSync(scriptPath, 'utf8')).toBe('#!/bin/sh\necho updated\n');
      expect(statSync(scriptPath).mode & 0o777).toBe(0o755);
      expect(write1Body.lineCount).toBe(3);
      expect(write1Body.etag).toBeTruthy();

      // 2) Optimistic concurrency conflict detection (409) and force overwrite
      const staleWrite = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({
          scope: 'node:dev',
          path: 'run.sh',
          content: '#!/bin/sh\necho stale\n',
          expectedMtimeMs: read1Body.mtimeMs - 5000,
        }),
      });
      expect(staleWrite.status).toBe(409);
      const staleErr = (await staleWrite.json()) as {
        error: { kind: string; mtimeMs?: number; size?: number };
      };
      expect(staleErr.error.kind).toBe('conflict');
      expect(typeof staleErr.error.mtimeMs).toBe('number');
      expect(readFileSync(scriptPath, 'utf8')).toBe('#!/bin/sh\necho updated\n');

      const forceWrite = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({
          scope: 'node:dev',
          path: 'run.sh',
          content: '#!/bin/sh\necho forced\n',
          expectedMtimeMs: read1Body.mtimeMs - 5000,
          force: true,
        }),
      });
      expect(forceWrite.status).toBe(200);
      expect(readFileSync(scriptPath, 'utf8')).toBe('#!/bin/sh\necho forced\n');

      // 3) Rejects traversal, external symlink, directory, NUL bytes, oversized payload, shared/.messages, and SuperAgent token
      const extSecret = join(env.outsideDir, 'secret.txt');
      writeFileSync(extSecret, 'keep-secret');
      symlinkSync(extSecret, join(env.workspaceDir, 'out-link.txt'));
      mkdirSync(join(env.workspaceDir, 'subdir'), { recursive: true });
      const msgDir = join(env.muhoHome, 'missions', 'files-demo', 'shared', '.messages');
      mkdirSync(msgDir, { recursive: true });
      writeFileSync(join(msgDir, 'm1.json'), '{}');

      const traversalRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({ scope: 'node:dev', path: '../escape.txt', content: 'x' }),
      });
      expect(traversalRes.status).toBe(400);

      const symlinkRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({ scope: 'node:dev', path: 'out-link.txt', content: 'pwned' }),
      });
      expect(symlinkRes.status).toBe(403);
      expect(readFileSync(extSecret, 'utf8')).toBe('keep-secret');

      const dirRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({ scope: 'node:dev', path: 'subdir', content: 'x' }),
      });
      expect(dirRes.status).toBe(400);

      const nulRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({ scope: 'node:dev', path: 'run.sh', content: 'a\0b' }),
      });
      expect(nulRes.status).toBe(415);

      const bigRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({
          scope: 'node:dev',
          path: 'run.sh',
          content: 'a'.repeat(MAX_PREVIEW_TEXT_BYTES + 10),
        }),
      });
      expect(bigRes.status).toBe(413);

      const internalMsgRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({ scope: 'shared', path: '.messages/m1.json', content: '{}' }),
      });
      expect(internalMsgRes.status).toBe(403);

      const superAgentRes = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${env.daemon.auth.secrets.superagentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ scope: 'node:dev', path: 'run.sh', content: 'hack' }),
      });
      expect(superAgentRes.status).toBe(403);

      // 4) Remote execution machine 3-step atomic write + conflict check
      const writtenPayloads: Array<{ path: string; text: string }> = [];
      let execCall = 0;
      env.hc.fileWrite = async (params) => {
        const text =
          typeof params.data === 'string'
            ? params.data
            : Buffer.from(params.data).toString('utf8');
        writtenPayloads.push({ path: params.path, text });
        return { path: params.path, bytes: Buffer.byteLength(text, 'utf8') };
      };
      env.hc.machineExec = async () => {
        execCall += 1;
        if (execCall === 1) {
          return {
            code: 0,
            signal: null,
            ms: 4,
            timed_out: false,
            truncated: false,
            stdout: Buffer.from(
              JSON.stringify({
                ok: true,
                realTarget: '/data/exp-repo/train.py',
                stagingPath: '/data/exp-repo/.tmp.muho-edit-abc123',
                mode: 0o644,
                mtimeMs: 1700000000000,
                size: 12,
              }),
            ).toString('base64'),
            stderr: '',
          };
        }
        return {
          code: 0,
          signal: null,
          ms: 5,
          timed_out: false,
          truncated: false,
          stdout: Buffer.from(
            JSON.stringify({
              ok: true,
              absPath: '/data/exp-repo/train.py',
              size: 19,
              mtimeMs: 1700000001234,
            }),
          ).toString('base64'),
          stderr: '',
        };
      };

      const remoteWrite = await fetch(`${base}/api/ui/missions/files-demo/files/write`, {
        method: 'PUT',
        headers: env.headers,
        body: JSON.stringify({
          scope: 'node:gpu',
          path: 'train.py',
          content: 'print("hello gpu")\n',
          expectedMtimeMs: 1700000000000,
        }),
      });
      expect(remoteWrite.status).toBe(200);
      const remoteBody = (await remoteWrite.json()) as {
        absPath: string;
        size: number;
        mtimeMs: number;
      };
      expect(remoteBody.absPath).toBe('/data/exp-repo/train.py');
      expect(remoteBody.mtimeMs).toBe(1700000001234);
      expect(writtenPayloads).toEqual([
        { path: '/data/exp-repo/.tmp.muho-edit-abc123', text: 'print("hello gpu")\n' },
      ]);
    } finally {
      await env.cleanup();
    }
  });
});
