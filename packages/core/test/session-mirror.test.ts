import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { openMuhoDatabase } from '../src/db/index.ts';
import { nodes, sessionMirrors } from '../src/db/schema.ts';
import { SessionMirrorService } from '../src/harnesses/session-mirror.ts';
import { MissionStore } from '../src/storage/mission-store.ts';

const a = { missionId: 'm', nodeId: 'n', machine: 'local', sessionId: 'A', remotePath: '/a' };
const b = { ...a, sessionId: 'B', remotePath: '/b' };
const line = (message: string) =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message } }) + '\n';

let cleanup: () => void;
afterEach(() => cleanup());

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'muho-mirror-'));
  const db = openMuhoDatabase(':memory:');
  cleanup = () => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  };
  const store = new MissionStore({ muhoHome: home, db: db.db });
  store.createMission(
    MissionFileSchema.parse({
      version: 1,
      mission: { id: 'm', name: 'mirror', background: '' },
      nodes: [
        {
          id: 'n',
          parent: null,
          hc: { machine: 'local', space: 'm', tag: 'n' },
          workspace: { path: home, isolation: 'none' },
          agent: { client: 'codex', role: 'dev' },
        },
      ],
    }),
  );
  const hc = new MockHcClient();
  await hc.fileWrite({ path: '/a', data: line('old') });
  await hc.fileWrite({ path: '/b', data: line('new') });
  const mirror = new SessionMirrorService({ store, hc });
  mirror.bindSession(a);
  const local = mirror.localSessionPath('m', 'A');
  const row = () => store.db.select().from(sessionMirrors).get();
  const sync = (limit?: number) => mirror.syncNodeSession('m', 'n', limit);

  // Hold an already captured response, allowing the next generation to read immediately.
  function holdRead(page = 1) {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const read = hc.fileRead.bind(hc);
    hc.fileRead = async (params) => {
      const result = await read(params);
      if (--page === 0) {
        started.resolve();
        await gate.promise;
      }
      return result;
    };
    return { started: started.promise, release: gate.resolve };
  }
  return { home, store, hc, mirror, local, row, sync, holdRead };
}

test('unbind removes a stale row and invalidates reads even if the row is already gone', async () => {
  const { store, mirror, row, sync, holdRead, local } = await fixture();
  const gate = holdRead();
  const pending = sync();
  await gate.started;
  store.patchNodeRuntime('m', 'n', { sessionId: 'B', rolloutPath: null });
  const runtime = store.getNodeRow('m', 'n');
  const yaml = readFileSync(store.missionYamlPath('m'), 'utf8');
  const generation = mirror.getBindGeneration('m', 'n');
  mirror.unbindSession('m', 'n');
  expect(row()).toBeUndefined();
  mirror.unbindSession('m', 'n');
  expect(mirror.getBindGeneration('m', 'n')).toBe(generation + 2);
  expect(store.getNodeRow('m', 'n')).toEqual(runtime);
  expect(readFileSync(store.missionYamlPath('m'), 'utf8')).toBe(yaml);
  gate.release();
  expect(await pending).toBeNull();
  expect(await sync()).toBeNull();
  expect(existsSync(local)).toBe(false);
});

for (const [name, change] of [
  ['ID only', (store: MissionStore) => store.patchNodeRuntime('m', 'n', { sessionId: 'B' })],
  [
    'reset',
    (store: MissionStore) =>
      store.patchNodeRuntime('m', 'n', { sessionId: null, rolloutPath: null }),
  ],
  ['path only', (store: MissionStore) => store.patchNodeRuntime('m', 'n', { rolloutPath: '/b' })],
  ['node deletion', (store: MissionStore) => store.db.delete(nodes).run()],
  ['mirror deletion', (store: MissionStore) => store.db.delete(sessionMirrors).run()],
  [
    'machine change',
    (store: MissionStore) => store.db.update(nodes).set({ hcMachine: 'gpu' }).run(),
  ],
] as const) {
  test(`runtime or mirror changed outside bindSession during fileRead: ${name}`, async () => {
    const { store, local, row, sync, holdRead } = await fixture();
    const gate = holdRead();
    const pending = sync();
    await gate.started;
    change(store);
    const afterChange = row();
    gate.release();
    expect(await pending).toBeNull();
    expect(await sync()).toBeNull();
    expect(row()).toEqual(afterChange);
    expect(existsSync(local)).toBe(false);
  });
}

test('same ID on a different path starts at line 1 and replaces every cached tail', async () => {
  const { mirror, local, row, hc, sync, holdRead } = await fixture();
  await sync();
  for (const tail of [1, 10]) {
    expect(mirror.readSessionTurns('m', 'n', tail).turns[0]?.text).toBe('old');
  }
  await hc.fileWrite({ path: '/a', data: line('old') + line('late') });
  const gate = holdRead();
  const pending = sync();
  await gate.started;
  mirror.bindSession({ ...a, remotePath: '/b' });
  expect(row()?.lineOffset).toBe(1);
  expect(mirror.readSessionTurns('m', 'n').turns).toEqual([]);
  expect(mirror.readSessionTurns('m', 'A').turns).toEqual([]);
  expect(await sync()).toMatchObject({ lineOffset: 2, appendedLines: 1 });
  gate.release();
  expect(await pending).toBeNull();
  expect(readFileSync(local, 'utf8')).toBe(line('new'));
  expect(row()).toMatchObject({ remotePath: '/b', lineOffset: 2 });
  for (const tail of [1, 10]) {
    expect(mirror.readSessionTurns('m', 'n', tail).turns[0]?.text).toBe('new');
  }
});

test('direct A -> B -> A invalidates active and queued reads while resuming the committed prefix', async () => {
  const { mirror, store, hc, local, row, sync, holdRead } = await fixture();
  await hc.fileWrite({ path: '/a', data: line('prefix') + line('late') });
  const gate = holdRead(2);
  const pending = sync(1);
  await gate.started;
  const queued = sync(10);
  const other = new SessionMirrorService({ store, hc });
  other.bindSession(b);
  other.bindSession(a);
  expect(other.getBindGeneration('m', 'n')).toBe(mirror.getBindGeneration('m', 'n'));
  expect(row()?.lineOffset).toBe(2);
  gate.release();
  expect(await pending).toBeNull();
  expect(await queued).toBeNull();
  expect(readFileSync(local, 'utf8')).toBe(line('prefix'));
  await hc.fileWrite({ path: '/a', data: line('prefix') + line('fresh') });
  expect(await sync()).toMatchObject({ lineOffset: 3, appendedLines: 1 });
  expect(readFileSync(local, 'utf8')).toBe(line('prefix') + line('fresh'));
});

test('unbind and rebind to the same target discards a delayed response and preserves history', async () => {
  const { mirror, hc, sync, local, row, holdRead } = await fixture();
  await sync();
  await hc.fileWrite({ path: '/a', data: line('old') + line('late') });
  const gate = holdRead();
  const pending = sync();
  await gate.started;
  mirror.unbindSession('m', 'n');
  mirror.bindSession(a);
  gate.release();
  expect(await pending).toBeNull();
  expect(row()?.lineOffset).toBe(2);
  expect(readFileSync(local, 'utf8')).toBe(line('old'));
});

test('a failed replacement can retry from line 1 and a later compaction rewrites the file', async () => {
  const { mirror, hc, sync, local, row } = await fixture();
  await sync();
  mirror.bindSession({ ...a, remotePath: '/replacement' });
  await expect(sync()).rejects.toThrow();
  expect(row()?.lineOffset).toBe(1);
  expect(readFileSync(local, 'utf8')).toBe(line('old'));
  await hc.fileWrite({ path: '/replacement', data: line('new') + line('more') });
  expect(await sync(1)).toMatchObject({ appendedLines: 2, lineOffset: 3 });
  expect(readFileSync(local, 'utf8')).toBe(line('new') + line('more'));
  await hc.fileWrite({ path: '/replacement', data: line('compacted') });
  expect(await sync()).toMatchObject({ appendedLines: 1, lineOffset: 2 });
  expect(readFileSync(local, 'utf8')).toBe(line('compacted'));
});

test('an identical bind stays coalesced, a competing cursor prevents duplicate appends', async () => {
  const { mirror, store, hc, local, row, sync, holdRead } = await fixture();
  const generation = mirror.getBindGeneration('m', 'n');
  const gate = holdRead();
  const pending = sync();
  await gate.started;
  mirror.bindSession(a);
  expect(mirror.getBindGeneration('m', 'n')).toBe(generation);
  const coalesced = sync();
  await new SessionMirrorService({ store, hc }).syncNodeSession('m', 'n');
  gate.release();
  expect(await pending).toBeNull();
  expect(await coalesced).toBeNull();
  expect(readFileSync(local, 'utf8')).toBe(line('old'));
  expect(row()?.lineOffset).toBe(2);
});

test('failed runtime projection rolls back a direct bind', async () => {
  const { store, mirror, row } = await fixture();
  const before = row();
  const generation = mirror.getBindGeneration('m', 'n');
  writeFileSync(store.missionYamlPath('m'), 'nodes: [');
  expect(() => mirror.bindSession(b)).toThrow();
  expect(mirror.getBindGeneration('m', 'n')).toBe(generation);
  expect(row()).toEqual(before);
  expect(store.getNodeRow('m', 'n')?.sessionId).toBe('A');
});

test('a failed append through a symlink leaves the cursor and target untouched', async () => {
  const { home, local, row, hc, sync } = await fixture();
  await sync();
  await hc.fileWrite({ path: '/a', data: line('old') + line('late') });
  const target = join(home, 'other');
  writeFileSync(target, 'untouched');
  rmSync(local);
  symlinkSync(target, local);
  await expect(sync()).rejects.toThrow();
  expect(readFileSync(target, 'utf8')).toBe('untouched');
  expect(row()?.lineOffset).toBe(2);
});
