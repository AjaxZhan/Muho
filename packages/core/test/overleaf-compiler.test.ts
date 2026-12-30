import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { type PaperCompileContext, PaperCompiler } from '../src/overleaf/compiler.ts';
import { querySyncTeX } from '../src/overleaf/synctex.ts';
import { tectonicCommand } from '../src/overleaf/tectonic.ts';

let compiler: PaperCompiler;
let ctx: PaperCompileContext;
let base: string;
const pdf = Buffer.from('%PDF-1.7\n% test\n%%EOF\n');

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'muho-compiler-'));
  ctx = { directory: join(base, 'paper'), cacheDir: join(base, 'cache') };
  mkdirSync(ctx.directory);
  compiler = new PaperCompiler();
});

afterEach(() => {
  compiler.dispose();
  rmSync(base, { recursive: true, force: true });
});

test('persists successful cloud previews and ignores invalid or failed downloads', async () => {
  expect(await compiler.last(ctx)).toBeNull();
  const root = '稿件/test paper.tex';
  const first = await compiler.compile(ctx, 'cloud', root, async (path) => {
    expect(path).toBe(root);
    return pdf;
  });
  expect(first.success).toBe(true);
  const revision = first.revision;
  expect(await new PaperCompiler().last(ctx)).toEqual(first);
  expect(statSync(join(ctx.cacheDir, `${revision}.pdf`)).mode & 0o777).toBe(0o600);
  expect(
    (await compiler.compile(ctx, 'cloud', root, async () => Buffer.from('<html>'))).success,
  ).toBe(false);
  const failed = await compiler.compile(ctx, 'cloud', root, async () => {
    throw new Error('Cookie: secret');
  });
  expect(failed.success).toBe(false);
  expect(JSON.stringify(failed)).not.toContain('secret');
  expect(await compiler.last(ctx)).toEqual(first);
  expect(await compiler.pdf(ctx, revision)).toEqual(pdf);
  await expect(compiler.synctex(ctx, { revision, file: root, line: 1 })).rejects.toThrow(
    'unavailable',
  );
  await expect(compiler.pdf(ctx, failed.revision)).rejects.toThrow();
  const next = await compiler.compile(ctx, 'cloud', root, async () => pdf);
  expect(next.revision).not.toBe(revision);
  expect(await compiler.pdf(ctx, revision)).toEqual(pdf);
  await compiler.compile(ctx, 'cloud', root, async () => pdf);
  await expect(compiler.pdf(ctx, revision)).rejects.toThrow();
  expect(readdirSync(ctx.cacheDir)).toHaveLength(3);
});

test('refuses invalid paths, cache symlinks, links to other PDFs, and malformed state', async () => {
  for (const path of [
    '../outside.tex',
    '/tmp/foo.tex',
    'a/../foo.tex',
    '.git/root.tex',
    'a\\b.tex',
    'a\0.tex',
    'f.pdf',
  ]) {
    await expect(compiler.compile(ctx, 'cloud', path, async () => pdf)).rejects.toThrow();
  }
  await expect(compiler.pdf(ctx, '../file')).rejects.toThrow();
  symlinkSync(ctx.directory, ctx.cacheDir);
  expect((await compiler.compile(ctx, 'cloud', 'main.tex', async () => pdf)).success).toBe(false);
  expect(readdirSync(ctx.directory)).toEqual([]);
  rmSync(ctx.cacheDir);
  const first = await compiler.compile(ctx, 'cloud', 'main.tex', async () => pdf);
  const outside = join(base, 'outside.pdf');
  writeFileSync(outside, pdf);
  const cached = join(ctx.cacheDir, `${first.revision}.pdf`);
  rmSync(cached);
  symlinkSync(outside, cached);
  await expect(compiler.pdf(ctx, first.revision)).rejects.toThrow();
  rmSync(cached);
  linkSync(outside, cached);
  await expect(compiler.pdf(ctx, first.revision)).rejects.toThrow();
  const state = join(ctx.cacheDir, 'preview.json');
  writeFileSync(state, 'null');
  await expect(compiler.last(ctx)).rejects.toThrow();
  expect((await compiler.compile(ctx, 'cloud', 'main.tex', async () => pdf)).success).toBe(false);
  expect(readFileSync(state, 'utf8')).toBe('null');
});

test('refuses to publish through a directory replaced while awaiting a cloud preview', async () => {
  const result = await compiler.compile(ctx, 'cloud', 'main.tex', async () => {
    rmSync(ctx.cacheDir, { recursive: true });
    symlinkSync(ctx.directory, ctx.cacheDir);
    return pdf;
  });
  expect(result.success).toBe(false);
  expect(readdirSync(ctx.directory)).toEqual([]);
});

test('superseding or disposing an in-flight download prevents late publication', async () => {
  let started: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let complete!: (value: Buffer) => void;
  const pending = new Promise<Buffer>((resolve) => {
    complete = resolve;
  });
  const old = compiler.compile(ctx, 'cloud', 'old.tex', async () => {
    started();
    return pending;
  });
  await entered;
  const next = await compiler.compile(ctx, 'cloud', 'new.tex', async () => pdf);
  expect((await old).success).toBe(false);
  complete(pdf);
  const cancelled = compiler.compile(ctx, 'cloud', 'other.tex', () => new Promise(() => {}));
  compiler.dispose();
  expect((await cancelled).log).toContain('cancelled');
  expect(await compiler.last(ctx)).toEqual(next);
});

test('a missing Tectonic installation suggests the synced preview without invoking it', async () => {
  const which = spyOn(Bun, 'which').mockReturnValue(null);
  try {
    const result = await compiler.compile(ctx, 'local', 'main.tex', async () => pdf);
    expect(result.success).toBe(false);
    expect(result.log).toContain('cloud preview');
    expect(readdirSync(ctx.cacheDir)).toEqual([]);
  } finally {
    which.mockRestore();
  }
});

test('SyncTeX converts scaled points and excludes files outside the snapshot', async () => {
  const data = gzipSync(
    'SyncTeX Version:1\nInput:1:/src/section.tex\nInput:2:/other.tex\n' +
      'Magnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n{1\n' +
      '(2,3:101,1000:20,10,0\n(1,5:6578176,13156352:1000,500,0\n}1\n',
  );
  const query = (position: object) =>
    querySyncTeX(data, '/src', '/src', { revision: 'test', ...position });
  const location = await query({ file: 'section.tex', line: 4 });
  expect(location.line).toBe(5);
  expect(location.x).toBeCloseTo(100, 2);
  expect(location.y).toBeCloseTo(200, 2);
  expect(await query({ page: 1, x: 0, y: 0 })).toEqual(location);
  for (const invalid of [
    { file: '../other.tex', line: 3 },
    { file: 'other.tex', line: 3 },
    { page: 2, x: 0, y: 0 },
    { page: 1, x: NaN, y: 0 },
    { file: 'section.tex', line: 0 },
  ]) {
    await expect(query(invalid)).rejects.toThrow();
  }
});

const command = tectonicCommand('/test', 'main.tex');
const bundles = command && join(command.env.TECTONIC_CACHE_DIR, 'bundles/data');
const offline =
  bundles &&
  existsSync(bundles) &&
  readdirSync(bundles).some((id) =>
    ['article.cls', 'IEEEtran.bst', 'graphicx.sty'].every((file) =>
      existsSync(join(bundles, id, file)),
    ),
  );

test.skipIf(!offline)(
  'offline Tectonic compiles a nested project and maps real PDF positions, preserving the last good revision on errors',
  async () => {
    const root = 'paper/main.tex';
    const source = join(ctx.directory, 'paper');
    mkdirSync(join(source, 'chap'), { recursive: true });
    const chapter = join(source, 'chap/sec.tex');
    writeFileSync(chapter, '\\section{Test}\nSentence one text\\par\nSentence two text\\par\n');
    writeFileSync(
      join(source, 'main.tex'),
      [
        '\\documentclass{article}',
        '\\usepackage{graphicx}',
        '\\begin{document}',
        'Testing page 1 here.\\par',
        '\\newpage',
        '\\input{chap/sec}',
        '\\includegraphics{image.png}',
        '\\cite{foo}',
        '\\bibliographystyle{IEEEtran}',
        '\\bibliography{refs}',
        '\\end{document}',
      ].join('\n'),
    );
    writeFileSync(
      join(source, 'refs.bib'),
      '@article{foo,title={A Research Note},author={A. Smith},journal={Letters},year={2020}}',
    );
    writeFileSync(
      join(source, 'image.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    const result = await compiler.compile(ctx, 'local', root);
    expect(result.success).toBe(true);
    expect(result.log).toContain('BibTeX');
    expect(result.log).not.toContain('warning:');
    expect(result.log).not.toContain(base);
    const revision = result.revision;
    const bytes = await compiler.pdf(ctx, revision);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(bytes.includes('/Image')).toBe(true);
    expect(existsSync(join(source, 'main.pdf'))).toBe(false);
    const hit = await compiler.synctex(ctx, { revision, file: 'paper/chap/sec.tex', line: 2 });
    expect(hit.page).toBe(2);
    // Coordinates inside "Sentence one" in the rendered two-page article.
    expect(hit.x).toBeCloseTo(133.77, 1);
    expect(hit.y).toBeCloseTo(156.6, 1);
    expect(await new PaperCompiler().synctex(ctx, { revision, page: 2, x: 160, y: 155 })).toEqual(
      hit,
    );
    writeFileSync(chapter, 'Good\\par\n\\unknownCommand\n');
    const failed = await compiler.compile(ctx, 'local', root);
    expect(failed.success).toBe(false);
    expect(failed.diagnostics[0]).toMatchObject({ file: 'paper/chap/sec.tex', line: 2 });
    expect(await compiler.last(ctx)).toEqual(result);
    expect(await compiler.pdf(ctx, revision)).toEqual(bytes);
    writeFileSync(chapter, 'Fixed\\par\n');
    expect((await compiler.compile(ctx, 'local', root)).success).toBe(true);
    expect(readdirSync(ctx.cacheDir).some((name) => name.startsWith('build-'))).toBe(false);
  },
);

test.skipIf(!offline)(
  'sandbox blocks external files and commands, rejects symlinks and cleans up a timed out TeX loop',
  async () => {
    const main = join(ctx.directory, 'main.tex');
    const outside = join(base, 'outside.tex');
    const marker = join(base, 'marker');
    writeFileSync(outside, 'private text');
    const run = (contents: string) => {
      writeFileSync(
        main,
        `\\documentclass{article}\n\\begin{document}\n${contents}\n\\end{document}`,
      );
      return compiler.compile(ctx, 'local', 'main.tex');
    };
    expect((await run(`\\input{${outside}}`)).success).toBe(false);
    writeFileSync(join(ctx.directory, 'credentials.txt'), 'SYNTHETICMARKER_sensitive');
    const secret = await run('Test\\InputIfFileExists{credentials.txt}{}{}');
    expect(secret.success).toBe(true);
    expect(secret.log ?? '').not.toContain('SYNTHETICMARKER');
    await run(`Test\\immediate\\write18{/usr/bin/touch ${marker}}`);
    expect(existsSync(marker)).toBe(false);
    const last = await compiler.last(ctx);
    writeFileSync(main, '% !TeX program = lualatex\n');
    const other = await compiler.compile(ctx, 'local', 'main.tex');
    expect(other.log).toContain('requested TeX engine');
    const link = join(ctx.directory, 'linked.tex');
    symlinkSync(outside, link);
    expect((await run('Test')).success).toBe(false);
    rmSync(link);
    const deadline = AbortSignal.timeout(500);
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(deadline);
    try {
      const timed = await run('\\loop\\iftrue\\repeat');
      expect(timed.log).toContain('timed out');
    } finally {
      timeout.mockRestore();
    }
    expect(await compiler.last(ctx)).toEqual(last);
    expect(readdirSync(ctx.cacheDir).some((name) => name.startsWith('build-'))).toBe(false);
  },
);
