import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeAccountFingerprint } from './credentials.ts';
import { type PaperSyncContext, PaperSyncService } from './paper-sync.ts';

const projectId = '507f1f77bcf86cd799439011';
const main = 'main.tex';
const base = 'alpha\nbeta\ngamma\n';
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

// Exercise the pinned SDK, including its Socket.IO version checks and separate readback.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'muho-sync-'));
  const directory = join(root, 'paper');
  const cacheDir = join(root, 'cache');
  const initial = join(cacheDir, 'base');
  mkdirSync(initial, { recursive: true });
  mkdirSync(directory);
  const write = (path: string, text: string | Buffer) => writeFileSync(join(directory, path), text);
  const read = (path: string) => readFileSync(join(directory, path), 'utf8');
  const docs = [{ _id: 'doc1', name: main, text: base, version: 7 }];
  const state = {
    user: 'alice',
    writes: 0,
    asset: undefined as Buffer | undefined,
    loseAck: '',
    failBefore: '',
    replaceAfter: '',
    onWrite: () => {},
    onTree: () => {},
    readonly: false,
    forbidden: 0,
  };
  const seed = (path: string, text: string | Buffer) => {
    write(path, text);
    writeFileSync(join(initial, path), text);
  };
  seed(main, base);
  let replies: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/project')
        return new Response(
          `<meta name="ol-csrfToken" content="test-csrf"><meta name="ol-user_id" content="${state.user}">`,
        );
      if (path === `/project/${projectId}`) {
        state.onTree();
        const project = {
          _id: projectId,
          name: 'test',
          rootFolder: [
            {
              _id: 'root',
              name: 'root',
              folders: [],
              docs: docs.map(({ _id, name }) => ({ _id, name })),
              fileRefs: state.asset ? [{ _id: 'image', name: 'fig.png' }] : [],
            },
          ],
        };
        return new Response(`<meta name="ol-project" content='${JSON.stringify(project)}'>`);
      }
      if (path === `/project/${projectId}/file/image` && state.asset)
        return new Response(new Uint8Array(state.asset));
      if (path === `/project/${projectId}/doc` && request.method === 'POST') {
        const { name } = (await request.json()) as { name: string };
        if (docs.some((doc) => doc.name === name)) return new Response('exists', { status: 400 });
        docs.push({ _id: 'created', name, text: '', version: 0 });
        return Response.json({ _id: 'created' });
      }
      if (path === '/socket.io/1/') {
        replies = [
          `5:::${JSON.stringify({ name: 'joinProjectResponse', args: [{ project: { _id: projectId }, permissionsLevel: state.readonly ? 'readOnly' : 'owner' }] })}`,
        ];
        return new Response('test:60:60:xhr-polling');
      }
      if (path === '/socket.io/1/xhr-polling/test') {
        if (request.method === 'GET') return new Response(replies.shift() ?? '8::');
        const packet = (await request.text()).match(/^5:(\d+)\+::(.*)$/);
        if (!packet) return new Response('1');
        const { name, args } = JSON.parse(packet[2]);
        const doc = docs.find((d) => d._id === args[0]);
        if (!doc) return new Response('Missing', { status: 404 });
        const ack = `6:::${packet[1]}+`;
        if (name === 'joinDoc') {
          const lines = Buffer.from(doc.text).toString('binary').split('\n');
          replies.push(ack + JSON.stringify([null, lines, doc.version, { ops: [] }, {}]));
        } else if (name === 'applyOtUpdate') {
          const { v, op } = args[1];
          if (v !== doc.version || state.failBefore === doc.name)
            return new Response('reset', { status: 503 });
          state.onWrite();
          state.writes++;
          for (const { p, i, d } of op)
            doc.text = doc.text.slice(0, p) + (i ?? '') + doc.text.slice(p + (d?.length ?? 0));
          doc.version++;
          if (state.loseAck === doc.name) return new Response('reset', { status: 503 });
          replies.push(
            `${ack}[null]`,
            `5:::${JSON.stringify({ name: 'otUpdateApplied', args: [{ doc: doc._id, v }] })}`,
          );
          if (state.replaceAfter === doc.name)
            state.onTree = () => {
              doc.text = 'collaborator';
              doc.version++;
              state.onTree = () => {};
            };
        }
        return new Response('1');
      }
      state.forbidden++;
      return new Response('Unexpected', { status: 404 });
    },
  });
  cleanups.push(() => {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  });
  const ctx: PaperSyncContext = {
    directory,
    cacheDir,
    instanceUrl: server.url.origin,
    generation: 'g1',
    projectId,
    credential: { cookie: 'fake-secret-for-test-only', source: 'ephemeral_cookie' },
  };
  const service = new PaperSyncService();
  const preview = () => service.preview(ctx);
  const publish = (revision: string, files = [main], resolutions?: Record<string, string>) =>
    service.publish(ctx, { revision, files, resolutions });
  return {
    ctx,
    docs,
    state,
    seed,
    read,
    write,
    preview,
    publish,
    service,
    index: join(cacheDir, 'sync', 'index.json'),
  };
}

test('disjoint edits merge via guarded OT, update local text and baseline once across windows', async () => {
  const { ctx, docs, state, write, read, preview, publish, index } = fixture();
  write(main, base.replace('alpha', '论文'));
  docs[0].text = base.replace('gamma', 'remote');
  const { files, revision } = await preview();
  const merged = '论文\nbeta\nremote\n';
  expect(files[0]).toMatchObject({ kind: 'merged', merged });
  let journal = '';
  state.onWrite = () => {
    journal = readFileSync(index, 'utf8');
  };
  const outcomes = await Promise.allSettled([
    publish(revision),
    new PaperSyncService().publish(ctx, { revision, files: [main] }),
  ]);
  expect(outcomes[0]).toMatchObject({
    status: 'fulfilled',
    value: { results: [{ path: main, ok: true }] },
  });
  expect(outcomes[1].status).toBe('rejected');
  expect(journal).toContain('"pending"');
  expect(journal).not.toContain(ctx.credential.cookie);
  expect(state.writes).toBe(1);
  expect(read(main)).toBe(merged);
  expect(docs[0].text).toBe(merged);
  expect((await preview()).files).toEqual([]);
});

test('adjacent edits require explicit resolution, all versions and unselected local bytes bind approval', async () => {
  const { write, docs, state, preview, publish } = fixture();
  write(main, base.replace('alpha', 'local'));
  docs[0].text = base.replace('beta', 'remote');
  const { files, revision } = await preview();
  expect(files[0]).toMatchObject({
    kind: 'conflict',
    base,
    local: 'local\nbeta\ngamma\n',
    remote: docs[0].text,
  });
  docs[0].version++;
  await expect(publish(revision, [main], { [main]: 'stale' })).rejects.toThrow('revision');
  const latest = await preview();
  write('new.bib', 'draft');
  await expect(publish(latest.revision)).rejects.toThrow('revision');
  expect((await publish((await preview()).revision)).results[0].ok).toBe(false);
  expect(state.writes).toBe(0);
  expect(
    (await publish((await preview()).revision, [main], { [main]: 'resolved' })).results[0].ok,
  ).toBe(true);
  expect(docs[0].text).toBe('resolved');
  expect((await preview()).files.map((f) => f.path)).toEqual(['new.bib']);
});

test('partial success, lost acknowledgement, restart and new local draft never replay the request', async () => {
  const { ctx, seed, docs, write, state, preview, publish, service } = fixture();
  const other = 'references.bib';
  seed(other, 'old');
  docs.push({ _id: 'doc2', name: other, text: 'old', version: 3 });
  write(main, 'first');
  write(other, 'approved');
  state.loseAck = other;
  const { revision } = await preview();
  const { results } = await publish(revision, [main, other]);
  expect(results.map((r) => r.ok)).toEqual([true, false]);
  expect((await service.history(ctx))[0].files[0].status).toBe('pending');
  write(other, 'offline edits');
  const restarted = new PaperSyncService();
  const review = await restarted.preview(ctx);
  expect(review.files).toMatchObject([
    { path: other, kind: 'local', base: 'approved', local: 'offline edits' },
  ]);
  expect((await restarted.history(ctx))[0].files[0].status).toBe('verified');
  await expect(publish(revision, [main, other])).rejects.toThrow('revision');
  expect(state.writes).toBe(2);
});

test('unapplied timeout offers a fresh retry, diverging independent readback never counts as success', async () => {
  const { ctx, state, write, preview, publish, service } = fixture();
  write(main, 'draft');
  state.failBefore = main;
  const { revision } = await preview();
  expect((await publish(revision)).results[0].ok).toBe(false);
  const retry = await preview();
  expect(retry.revision).not.toBe(revision);
  expect((await service.history(ctx))[0].files[0].status).toBe('retry');
  state.failBefore = '';
  state.replaceAfter = main;
  expect((await publish(retry.revision)).results[0].ok).toBe(false);
  expect((await preview()).files[0].remote).toBe('collaborator');
  expect((await service.history(ctx))[0].files[0].status).toBe('review');
  expect(state.writes).toBe(1);
});

test('a version change between recheck and SDK dispatch prevents OT', async () => {
  const { state, docs, write, preview, publish, service, ctx } = fixture();
  write(main, 'draft');
  const { revision } = await preview();
  let requests = 0;
  state.onTree = () => {
    if (++requests === 2) docs[0].version++;
  };
  expect((await publish(revision)).results[0].ok).toBe(false);
  expect(state.writes).toBe(0);
  await preview();
  expect((await service.history(ctx))[0].files[0].status).toBe('review');
  state.readonly = true;
  await expect(preview()).rejects.toThrow('permission');
});

test('a local edit during merge is never replaced by readback, and cancellation stops further writes', async () => {
  const { ctx, state, docs, write, read, preview, publish } = fixture();
  const controller = new AbortController();
  ctx.signal = controller.signal;
  write(main, base.replace('alpha', 'mine'));
  docs[0].text = base.replace('gamma', 'theirs');
  const { revision } = await preview();
  state.onWrite = () => write(main, 'another draft');
  expect((await publish(revision)).results[0].ok).toBe(true);
  expect(read(main)).toBe('another draft');
  const next = await preview();
  expect(next.files[0]).toMatchObject({ base: 'mine\nbeta\ntheirs\n', kind: 'local' });
  state.onTree = () => controller.abort();
  await expect(publish(next.revision)).rejects.toThrow();
  expect(state.writes).toBe(1);
});

test('document identity links remote renames, with manual review for unguarded deletion', async () => {
  const { docs, read, preview, publish, state } = fixture();
  await preview();
  docs[0].name = 'renamed.tex';
  const { files, revision } = await preview();
  expect(files[0]).toMatchObject({ kind: 'deleted', path: main });
  expect(files[0].reason).toContain('renamed.tex');
  expect(files[1].reason).toContain(main);
  const { results } = await publish(revision, [main, 'renamed.tex']);
  expect(results.map((file) => file.ok)).toEqual([false, true]);
  expect(read(main)).toBe(base);
  expect(read('renamed.tex')).toBe(base);
  expect(state.writes).toBe(0);
});

test('remote-only edits pull, new text is created once and binary changes retain both copies', async () => {
  const { state, seed, docs, write, read, preview, publish } = fixture();
  docs[0].text = 'remote only';
  seed('fig.png', Buffer.from([0, 1]));
  state.asset = Buffer.from([0, 2]);
  write('chapter.tex', 'chapter');
  let review = await preview();
  expect(review.files.map((file) => file.kind)).toEqual(['new', 'binary', 'remote']);
  expect(
    (await publish(review.revision, [main, 'fig.png', 'chapter.tex'])).results.map((r) => r.ok),
  ).toEqual([true, true, true]);
  expect(read(main)).toBe('remote only');
  expect(read('fig.png')).toBe('\0\u0002');
  expect(docs[1].text).toBe('chapter');
  write('fig.png', Buffer.from([0, 3]));
  state.asset = Buffer.from([0, 4]);
  review = await preview();
  expect((await publish(review.revision, ['fig.png'])).results[0].ok).toBe(false);
  expect(read('fig.png')).toBe('\0\u0003');
  expect(state.asset[1]).toBe(4);
  expect(state.forbidden).toBe(0);
});

test('offline checkpoints deduplicate, exclude secrets and build output and restore as a recoverable local draft', async () => {
  const { ctx, service, write, read, docs, state } = fixture();
  const offline = { ...ctx, credential: undefined };
  expect(await service.checkpoint(offline, 'agent')).toBeNull();
  mkdirSync(join(ctx.directory, 'parts'));
  write('parts/method.tex', 'draft');
  for (const path of [
    '.olauth',
    'token.txt',
    'credentials.json',
    'main.pdf',
    'main.aux',
    'test.log',
  ])
    write(path, 'ignore');
  const entry = await service.checkpoint(offline, 'agent');
  expect(entry?.files.map((f) => f.path)).toEqual(['parts/method.tex']);
  expect(await service.checkpoint(offline, 'agent')).toBeNull();
  write('parts/method.tex', 'new draft');
  expect((await service.restore(offline, entry?.id ?? '')).results[0].ok).toBe(true);
  expect(read('parts/method.tex')).toBe('draft');
  expect((await service.history(offline))[1].files[0].after).toBe('new draft');
  expect(docs[0].text).toBe(base);
  expect(state.writes).toBe(0);
});

test('reject replaced identity, account change, stale generation, symlink and broken state', async () => {
  const { ctx, write, preview, publish, service, state, docs, index } = fixture();
  write(main, 'changed');
  const { revision } = await preview();
  docs[0]._id = 'replaced';
  await expect(publish(revision)).rejects.toThrow('revision');
  expect((await preview()).files[0].kind).toBe('conflict');
  state.user = 'bob';
  await expect(preview()).rejects.toThrow('account');
  await expect(service.history({ ...ctx, generation: 'g2' })).rejects.toThrow('binding');
  const first = await service.checkpoint(ctx, 'local');
  if (!first) throw new Error('Missing local checkpoint');
  rmSync(join(ctx.directory, main));
  symlinkSync(join(ctx.cacheDir, 'base', main), join(ctx.directory, main));
  expect((await service.restore(ctx, first.id)).results[0].ok).toBe(false);
  expect(readFileSync(join(ctx.cacheDir, 'base', main), 'utf8')).toBe(base);
  writeFileSync(index, '{broken');
  await expect(service.checkpoint(ctx, 'local')).rejects.toThrow();
  expect(readFileSync(index, 'utf8')).toBe('{broken');
  expect(state.writes).toBe(0);
});

test('the first sync respects the account pinned when the project was bound', async () => {
  const { ctx, state, preview } = fixture();
  const account = computeAccountFingerprint(ctx.instanceUrl, {
    accountUserId: 'alice',
    accountEmail: null,
  });
  writeFileSync(join(ctx.cacheDir, 'account'), account);
  state.user = 'bob';
  await expect(preview()).rejects.toThrow('account');
  state.user = 'alice';
  expect((await preview()).files).toEqual([]);
});
