import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import type { HarnessClient } from '@muho/shared';
import { getHarnessAdapter, type NodeLaunchContext } from '../src/harnesses/index.ts';
import { agySessionRole, isKnownChildSession } from '../src/harnesses/session-lineage.ts';

let home: string;
let cwd: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'muho-discovery-')));
  cwd = join(home, 'repo[1]');
  mkdirSync(cwd);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const python = Bun.which('python3')!;
const hc = {
  async machineExec({ argv }: { argv: string[] }) {
    // Only the fixture binaries may be discovered by subprocesses.
    const result = Bun.spawnSync([python, ...argv.slice(1)], {
      env: { HOME: home, PATH: home },
      cwd,
    });
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    return { code: result.exitCode, stdout: result.stdout.toString('base64') };
  },
} as unknown as HcClient;

function context(client: HarnessClient, sessionId: string | null): NodeLaunchContext {
  return {
    missionId: 'mission',
    effectiveWorkspacePath: cwd,
    nodeToken: 'test',
    developerInstructions: '',
    node: {
      id: 'node',
      description: '',
      parent: null,
      hc: { machine: 'local', space: 'test', tag: client, address: null },
      workspace: { path: cwd, isolation: 'none' },
      agent: { client, session_id: sessionId, role: 'worker', config: {} },
    },
  };
}

function lookup(client: HarnessClient, id: string | null) {
  return getHarnessAdapter(client).discoverSessionFallback(context(client, id), hc);
}

function dbAt(relativePath: string) {
  const path = join(home, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  return new Database(path);
}

function log(relativePath: string, time: number, ...entries: unknown[]) {
  const path = join(home, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  utimesSync(path, time, time);
  return path;
}

async function verifyPin(client: HarnessClient, root = 'root', child = 'child') {
  expect((await lookup(client, root))?.sessionId).toBe(root);
  expect(await lookup(client, 'missing')).toBeNull();
  expect(await lookup(client, child)).toBeNull();
}

async function verifyLineage(client: HarnessClient) {
  await verifyPin(client);
  expect(await isKnownChildSession(context(client, 'child'), hc)).toBe(true);
  for (const id of ['root', 'archived', 'missing', null]) {
    expect(await isKnownChildSession(context(client, id), hc)).toBe(false);
  }
  expect(await lookup(client, 'archived')).toBeNull();
}

test('Codex skips internal sources, subagent spawns and archives, preserving older CLI forks', async () => {
  const db = dbAt('.codex/state_5.sqlite');
  db.exec(
    'CREATE TABLE threads(id, cwd, rollout_path, source, archived, updated_at, forked_from_id)',
  );
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run('root', cwd, 'root.jsonl', 'cli', 0, 1, 'previous');
  for (let i = 2; i < 35; i++) insert.run('other-' + i, cwd, 'other.jsonl', '"cli"', 0, i, null);
  insert.run('archived', cwd, 'a.jsonl', 'cli', 1, 35, null);
  insert.run('internal', cwd, 'i.jsonl', 'exec', 0, 36, null);
  const source = JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: 'root' } } });
  insert.run('child', cwd, 'c.jsonl', source, 0, 37, null);
  db.close();
  await verifyLineage('codex');
  expect(await lookup('codex', 'internal')).toBeNull();
  expect(await isKnownChildSession(context('codex', 'internal'), hc)).toBe(false);
  expect((await lookup('codex', null))?.sessionId).toBe('other-34');
});

test('OpenCode checks native parent and time_archived before consulting the CLI', async () => {
  const db = dbAt('.local/share/opencode/opencode.db');
  db.exec('CREATE TABLE session(id, directory, time_updated, parent_id, time_archived)');
  const insert = db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)');
  insert.run('root', cwd, 1, null, null);
  insert.run('other', cwd, 2, null, null);
  insert.run('child', cwd, 3, 'root', null);
  insert.run('archived', cwd, 4, null, 4);
  db.close();
  writeFileSync(
    join(home, 'opencode'),
    '#!/bin/sh\necho \'[{"id":"child","directory":"' + cwd + '"}]\'\n',
    { mode: 0o755 },
  );
  await verifyLineage('opencode');
  expect(await lookup('opencode', null)).toEqual({ sessionId: 'other', logPath: '' });
});

test('Legacy schemas keep exact roots and use matching Codex session_meta for known children', async () => {
  const codex = dbAt('.codex/state_5.sqlite');
  codex.exec('CREATE TABLE threads(id, cwd, rollout_path)');
  const path = log('child.jsonl', 1, {
    type: 'session_meta',
    payload: { id: 'child', source: { subagent: 'review' } },
  });
  codex.run('INSERT INTO threads VALUES (?, ?, ?)', ['child', cwd, path]);
  codex.run('INSERT INTO threads VALUES (?, ?, ?)', ['root', cwd, 'root.jsonl']);
  codex.close();
  await verifyPin('codex');
  expect(await isKnownChildSession(context('codex', 'child'), hc)).toBe(true);
  expect(await isKnownChildSession({ ...context('codex', 'root'), transcriptPath: path }, hc)).toBe(
    false,
  );
  const open = dbAt('.local/share/opencode/opencode.db');
  open.exec('CREATE TABLE session_v2(id, cwd)');
  open.run('INSERT INTO session_v2 VALUES (?, ?)', ['root', cwd]);
  open.close();
  await verifyPin('opencode');
  expect(await isKnownChildSession(context('opencode', 'root'), hc)).toBe(false);
});

test('MiniMax rejects pinned children and archives even with a matching permanent transcript', async () => {
  const db = dbAt('.minimax/v2/sqlite/runtime-state.sqlite');
  db.exec(
    'CREATE TABLE local_runtime_sessions(session_id, workspace_dir, history_relative_dir, parent_session_id, archived, updated_at_ms)',
  );
  for (const [index, id] of ['root', 'other', 'child', 'archived'].entries()) {
    const relative = '2026/12/30/session_' + Buffer.from(id).toString('base64url');
    log('.minimax/v2/sessions/' + relative + '/messages.jsonl', index, {});
    db.run('INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      cwd,
      relative,
      id === 'child' ? 'root' : null,
      Number(id === 'archived'),
      index,
    ]);
  }
  db.close();
  await verifyLineage('mcode');
  expect((await lookup('mcode', null))?.sessionId).toBe('other');
});

const identity = {
  type: 'SYSTEM_MESSAGE',
  content: 'Node Identity: mission=mission node=node parent=none',
};
const agyPath = (id: string) =>
  '.gemini/antigravity-cli/brain/' + id + '/.system_generated/logs/transcript_full.jsonl';

test('AGY inherited identity and first sender indicate delegation, later reports do not', async () => {
  const db = dbAt('.gemini/antigravity-cli/conversation_summaries.db');
  db.exec(
    'CREATE TABLE conversation_summaries(conversation_id, workspace_uris, last_modified_time, archived)',
  );
  for (const [index, id] of ['root', 'other', 'child', 'archived'].entries()) {
    db.run('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)', [
      id,
      JSON.stringify(['file://' + cwd]),
      index,
      Number(id === 'archived'),
    ]);
  }
  db.close();
  const sender = 'c341f1a0-5393-49ed-be9f-bc7d65e4f247';
  const delegation = {
    type: 'GENERIC',
    content:
      '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-29T09:54:00Z sender=' +
      sender +
      ' priority=MESSAGE_PRIORITY_HIGH content=audit',
  };
  const turn = { type: 'USER_INPUT', content: 'start' };
  log(agyPath('root'), 1, identity, turn, delegation);
  log(agyPath('other'), 2, { type: 'USER_INPUT', content: 'hello' });
  log(agyPath('child'), 3, identity, delegation, turn);
  log(agyPath('archived'), 4, identity);
  await verifyLineage('agy');
  expect(await agySessionRole(context('agy', 'root'), hc)).toBe('root');
  expect(await agySessionRole(context('agy', 'child'), hc)).toBe('child');
  expect(await agySessionRole(context('agy', 'archived'), hc)).toBe('unknown');
  expect((await lookup('agy', null))?.sessionId).toBe('root');
});

test('AGY without a database requires independent workspace or ID evidence', async () => {
  log(agyPath('root'), 1, identity);
  log(agyPath('child'), 2, identity, { type: 'USER_INPUT', sender: 'root', content: 'work' });
  expect(await lookup('agy', null)).toBeNull();
  await verifyPin('agy');
  expect(await isKnownChildSession(context('agy', 'child'), hc)).toBe(true);
  expect(await agySessionRole(context('agy', 'root'), hc)).toBe('unknown');
  expect(await agySessionRole(context('agy', 'missing'), hc)).toBe('unknown');
});

test('AGY requires a genuine initial user turn or matching native root ID', async () => {
  log(agyPath('explicit'), 1, identity, {
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    content: 'hello',
  });
  log(agyPath('self'), 2, { rootConversationId: 'self' });
  log(agyPath('delegated'), 3, { root_conversation_id: 'self' });
  log(agyPath('injected'), 4, { ...identity, type: 'USER_INPUT' });
  log(agyPath('empty'), 5, { type: 'USER_INPUT', content: ' ' });
  log(agyPath('assistant'), 6, { type: 'PLANNER_RESPONSE', content: 'hello' });
  for (const id of ['explicit', 'self']) {
    expect(await agySessionRole(context('agy', id), hc)).toBe('root');
  }
  expect(await agySessionRole(context('agy', 'delegated'), hc)).toBe('child');
  for (const id of ['injected', 'empty', 'assistant', null]) {
    expect(await agySessionRole(context('agy', id), hc)).toBe('unknown');
  }
  const transcriptPath = log('custom/hint/.system_generated/logs/transcript.jsonl', 7, {
    type: 'USER_INPUT',
    content: 'hello',
  });
  expect(await agySessionRole({ ...context('agy', 'hint'), transcriptPath }, hc)).toBe('root');
  expect(await agySessionRole({ ...context('agy', 'other'), transcriptPath }, hc)).toBe('unknown');
});

test('AGY distinguishes a missing parent column from a null parent and prioritizes child evidence', async () => {
  const db = dbAt('.gemini/antigravity-cli/conversation_summaries.db');
  db.exec('CREATE TABLE conversation_summaries(conversation_id, root_conversation_id)');
  db.run('INSERT INTO conversation_summaries VALUES (?, ?)', ['legacy', null]);
  db.run('INSERT INTO conversation_summaries VALUES (?, ?)', ['self', 'self']);
  log(agyPath('legacy'), 1, identity);
  expect(await agySessionRole(context('agy', 'legacy'), hc)).toBe('unknown');
  expect(await agySessionRole(context('agy', 'self'), hc)).toBe('root');
  db.exec('ALTER TABLE conversation_summaries ADD COLUMN parent_conversation_id');
  db.run('INSERT INTO conversation_summaries VALUES (?, ?, ?)', ['nested', null, 'legacy']);
  db.close();
  expect(await agySessionRole(context('agy', 'legacy'), hc)).toBe('root');
  log(agyPath('nested'), 2, { type: 'USER_INPUT', content: 'later user turn' });
  expect(await agySessionRole(context('agy', 'nested'), hc)).toBe('child');
  log(agyPath('legacy'), 3, identity, { type: 'USER_INPUT', sender: 'self', content: 'work' });
  expect(await agySessionRole(context('agy', 'legacy'), hc)).toBe('child');
});

test('OMP preserves sibling forks, finds pins older than 60 records and verifies nested header IDs', async () => {
  const dir = '.omp/agent/sessions/-repo[1]/';
  const header = { type: 'session', cwd };
  const parent = log(dir + 'parent.jsonl', 1, { ...header, id: 'parent' });
  log(dir + 'fork.jsonl', 2, { type: 'title' }, { ...header, id: 'root', parentSession: parent });
  for (let i = 3; i < 65; i++) log(dir + i + '.jsonl', i, { ...header, id: 'other-' + i });
  log(dir + 'archived.jsonl', 65, { ...header, id: 'archived', archived: true });
  const child = log(dir + 'parent/scout.jsonl', 66, {
    ...header,
    id: 'child',
    parentSession: parent,
  });
  await verifyLineage('omp');
  expect((await lookup('omp', null))?.sessionId).toBe('other-64');
  expect(await isKnownChildSession({ ...context('omp', 'root'), transcriptPath: child }, hc)).toBe(
    false,
  );
  const hint = log('custom/parent/task.jsonl', 1, {
    ...header,
    id: 'hint',
    parentSession: join(home, 'custom/parent.jsonl'),
  });
  expect(await isKnownChildSession({ ...context('omp', 'hint'), transcriptPath: hint }, hc)).toBe(
    true,
  );
});

test('Claude skips agent files, sidechains and conflicting workspaces', async () => {
  const project = '.claude/projects/' + cwd.replace(/[^A-Za-z0-9_-]/g, '-') + '/';
  log(project + 'root.jsonl', 1, { sessionId: 'root', cwd, isSidechain: false });
  log(project + 'other.jsonl', 2, { sessionId: 'other', cwd });
  log(
    project + 'child.jsonl',
    3,
    { type: 'queue-operation', sessionId: 'child' },
    { sessionId: 'child', isSidechain: true },
  );
  log(project + 'agent-team.jsonl', 4, { sessionId: 'agent-team' });
  log(project + 'foreign.jsonl', 5, { sessionId: 'foreign', cwd: home });
  await verifyPin('claude');
  expect((await lookup('claude', null))?.sessionId).toBe('other');
});

test('Pi uses header ID and cwd, accepting root forks but skipping malformed records', async () => {
  const dir = '.pi/agent/sessions/--' + cwd.slice(1).replaceAll('/', '-') + '--/';
  const header = { type: 'session', cwd };
  log(dir + 'fork.jsonl', 1, { ...header, id: 'root', parentSession: 'original.jsonl' });
  log(dir + 'other.jsonl', 2, { ...header, id: 'other' });
  log(dir + 'agent.jsonl', 3, { ...header, id: 'child', isSubagent: true });
  log(dir + 'wrong.jsonl', 4, { ...header, id: 'wrong', cwd: home });
  log(dir + 'missing.jsonl', 5, null);
  await verifyPin('pi');
  expect((await lookup('pi', null))?.sessionId).toBe('other');
});

test('Kimi exact lookup only returns the main wire and ignores an agent-only directory', async () => {
  log('.kimi-code/projects.json', 1, { projects: { demo: { root: cwd } } });
  const dir = '.kimi-code/sessions/demo/';
  for (const [time, id] of ['session_root', 'session_other', 'session_child'].entries()) {
    const agent = id === 'session_child' ? 'agent-0' : 'main';
    log(dir + id + '/agents/' + agent + '/wire.jsonl', time, {});
    utimesSync(join(home, dir, id), time, time);
  }
  await verifyPin('kimi', 'session_root', 'session_child');
  expect((await lookup('kimi', null))?.sessionId).toBe('session_other');
  expect((await lookup('kimi', 'session_root'))?.logPath).toEndWith(
    '/session_root/agents/main/wire.jsonl',
  );
});

test('Wrong-ID responses and unavailable probes cannot invalidate pins', async () => {
  const ctx = context('codex', 'root');
  const stdout = Buffer.from(
    JSON.stringify({ childSessionId: 'other', sessionId: 'other', logPath: '/other' }),
  ).toString('base64');
  const wrong = { machineExec: async () => ({ code: 0, stdout }) } as unknown as HcClient;
  expect(await getHarnessAdapter('codex').discoverSessionFallback(ctx, wrong)).toBeNull();
  expect(await isKnownChildSession(ctx, wrong)).toBe(false);
  const offline = {
    machineExec: async () => {
      throw new Error('offline');
    },
  } as unknown as HcClient;
  expect(await isKnownChildSession(ctx, offline)).toBe(false);
  expect(await agySessionRole(context('agy', 'root'), offline)).toBe('unknown');
  expect(await agySessionRole(context('agy', 'root'), wrong)).toBe('unknown');
});

test('CLI-only lookup checks exact IDs and ignores archived or child rows', async () => {
  for (const client of ['opencode', 'kimi'] as const) {
    const items = ['child', 'archived', 'other', 'root'].map((id) => ({
      id,
      directory: cwd,
      sessionDir: join(home, id),
      parentID: id === 'child' ? 'root' : null,
      agentId: id === 'child' ? 'agent-1' : 'main',
      archived: id === 'archived',
    }));
    writeFileSync(join(home, client), "#!/bin/sh\necho '" + JSON.stringify(items) + "'\n", {
      mode: 0o755,
    });
    await verifyPin(client);
    expect((await lookup(client, null))?.sessionId).toBe('other');
    expect(await lookup(client, 'archived')).toBeNull();
  }
});
