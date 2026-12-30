import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { HARNESS_CLIENT_IDS, type HarnessClient, MissionFileSchema } from '@muho/shared';
import { runCli } from '../../cli/src/runner.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';
import { SessionConflict } from '../src/harnesses/session-binding.ts';
import { buildThinClientScript } from '../src/tunnel/thin-client.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(client: HarnessClient, sessionId: string | null = null) {
  const home = mkdtempSync(join(tmpdir(), 'muho-foreground-'));
  const hc = new MockHcClient();
  const open = () => new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
  let daemon = open();
  let info = await daemon.start(0);
  cleanups.push(async () => {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  });
  const missionId = 'lab';
  const nodeId = 'worker';
  daemon.store.createMission(
    MissionFileSchema.parse({
      mission: { id: missionId, name: 'Session bindings' },
      nodes: [nodeId, 'peer'].map((id) => ({
        id,
        parent: null,
        workspace: { path: home },
        hc: { machine: 'local', space: 'lab', tag: id },
        agent: { client, session_id: id === nodeId ? sessionId : 'occupied', role: id },
      })),
    }),
  );
  const row = () => daemon.store.getNodeRow(missionId, nodeId)!;
  const token = daemon.auth.issueNodeToken(missionId, nodeId);
  const post = (path: string, body: unknown) =>
    fetch(info.url + '/api/ui/missions/lab' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + info.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const resume = (body: object = {}) => post('/nodes/worker/resume', body);
  async function hook(body: object, launch = row().sessionLaunchId) {
    const response = await fetch(info.url + '/api/agent/hook/session-start', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        ...(launch ? { 'X-Muho-Launch-Id': launch } : {}),
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return response.json();
  }
  const yamlId = () => daemon.store.readMissionYaml(missionId).nodes[0]?.agent?.session_id;
  return {
    home,
    hc,
    row,
    hook,
    resume,
    post,
    yamlId,
    token,
    get daemon() {
      return daemon;
    },
    get url() {
      return info.url;
    },
    async restartServer(whileStopped?: () => void) {
      await daemon.stop();
      whileStopped?.();
      daemon = open();
      info = await daemon.start(0);
    },
  };
}

function ui(session_id: string, muho_sequence: number, source = 'switch') {
  return { session_id, muho_sequence, source, muho_foreground: true };
}

const twoHours = 2 * 60 * 60 * 1000;

async function detachedAgent(client: 'codex' | 'agy' | 'claude') {
  const f = await fixture(client, 'root');
  expect((await f.post('/reconcile', {})).ok).toBe(true);
  const address = f.row().hcAddress!;
  f.daemon.store.patchNodeRuntime('lab', 'worker', { hcStatus: 'idle' });
  f.hc.setTerminalStatus(address, { state: 'idle', app: client === 'agy' ? 'antigravity' : client });
  f.hc.execHandler = () => ({
    code: 0, signal: null, stderr: '', timed_out: false, truncated: false, ms: 1,
    stdout: Buffer.from(JSON.stringify({ sessionId: 'root', logPath: '/tmp/root.jsonl' })).toString('base64'),
  });
  return { f, address };
}

for (const client of ['codex', 'agy', 'claude'] as const) {
  test(client + ' releases only after two idle hours and resumes once across Server restart', async () => {
    const { f, address } = await detachedAgent(client);
    await f.daemon.sweepIdleAgents(0);
    await f.daemon.sweepIdleAgents(twoHours - 1);
    expect((await f.hc.terminalGet(address)).state).toBe('live');
    await f.daemon.sweepIdleAgents(twoHours);
    expect((await f.hc.terminalGet(address)).state).toBe('finished');
    expect(f.row().idleReleasedAt).toBe(twoHours);
    expect(f.yamlId()).toBe('root');
    await f.hc.terminalRm(address);
    await f.restartServer();
    expect((await f.post('/reconcile?respawn_stopped=true', {})).ok).toBe(true);
    expect(f.row().idleReleasedAt).toBe(twoHours);
    const [entered, delivered] = await Promise.all([
      f.daemon.ensureAgentNodeAlive('lab', 'worker'),
      f.daemon.ensureAgentNodeAlive('lab', 'worker', { trigger: 'delivery' }),
    ]);
    expect(entered.action).toBe('resume');
    expect(delivered.address).toBe(entered.address);
    expect(f.hc.getTerminalArgv(entered.address!)).toContain('root');
    expect(f.row().idleReleasedAt).toBeNull();
  });
}

test('activity, blocked prompts, unverified sessions and failed kills protect the running terminal', async () => {
  const { f, address } = await detachedAgent('codex');
  const term = await f.hc.terminalGet(address);
  await f.daemon.sweepIdleAgents(0);
  term.turn++;
  await f.daemon.sweepIdleAgents(twoHours);
  expect(term.state).toBe('live');
  term.status = { app: 'codex', state: 'blocked', kind: 'permission' };
  await f.daemon.sweepIdleAgents(2 * twoHours);
  term.status = { app: 'codex', state: 'done' };
  await f.daemon.sweepIdleAgents(3 * twoHours);
  const verify = f.hc.execHandler;
  f.hc.execHandler = undefined;
  await f.daemon.sweepIdleAgents(4 * twoHours);
  expect(term.state).toBe('live');
  f.hc.execHandler = verify;
  f.hc.terminalKill = async () => { throw new Error('offline'); };
  await f.daemon.sweepIdleAgents(5 * twoHours);
  await f.daemon.sweepIdleAgents(6 * twoHours);
  expect(f.row().idleReleasedAt).toBeNull();
  expect(term.labels['muho.node']).toBe('worker');
});

test('queued work wakes a released Agent and is delivered once to the replacement', async () => {
  const { f, address } = await detachedAgent('codex');
  await f.daemon.sweepIdleAgents(0);
  await f.daemon.sweepIdleAgents(twoHours);
  expect(f.row().idleReleasedAt).toBe(twoHours);
  f.daemon.delivery.enqueueMessage({
    missionId: 'lab', fromNode: 'user:web', toNode: 'worker', content: 'verify after wake',
  });
  for (let attempt = 0; attempt < 100 && f.row().idleReleasedAt; attempt++) {
    await Bun.sleep(20);
  }
  expect(f.row().hcAddress).not.toBe(address);
  await f.daemon.delivery.flushTarget('lab', 'worker');
  await f.daemon.delivery.flushTarget('lab', 'worker');
  expect(f.hc.sentMessages).toHaveLength(1);
  expect(f.row().hcAddress).toBe(f.hc.sentMessages[0]!.terminal);
  expect(f.hc.sentMessages[0]?.text).toContain('verify after wake');
});

test('new activity during native session verification cancels idle release', async () => {
  const { f, address } = await detachedAgent('agy');
  await f.daemon.sweepIdleAgents(0);
  const verify = f.hc.execHandler!;
  f.hc.execHandler = (params) => {
    f.hc.setTerminalStatus(address, { app: 'antigravity', state: 'working' });
    return verify(params);
  };
  await f.daemon.sweepIdleAgents(twoHours);
  expect((await f.hc.terminalGet(address)).status?.state).toBe('working');
  expect(f.row().idleReleasedAt).toBeNull();
});

for (const client of HARNESS_CLIENT_IDS) {
  test(client + ' keeps the root through delegation, new, resume and archive', async () => {
    const f = await fixture(client);
    const observed = ['omp', 'pi', 'opencode'].includes(client);
    function root(id: string, sequence: number, source: string) {
      if (observed) return ui(id, sequence, source);
      if (client === 'agy') return { conversationId: id, rootConversationId: id, source };
      return { session_id: id, source };
    }
    await f.hook(root('A', 1, 'startup'));
    const initial = f.row();
    expect(initial.sessionId).toBe('A');
    expect(f.yamlId()).toBe('A');
    await f.hook(root('A', 1, 'startup'));
    for (const body of [
      { session_id: 'C', hook_event_name: 'SubagentStart' },
      { session_id: 'C', parent_session_id: 'A' },
      { session_id: 'C', team_name: 'team' },
      { session_id: 'A', agent_id: 'agent-0', transcript_path: '/tmp/agent.jsonl' },
      { session_id: 'C', source: 'compact' },
      { conversationId: 'C', rootConversationId: 'A', transcriptPath: '/tmp/C.jsonl' },
    ])
      await f.hook(body);
    expect(f.row().bindingVersion).toBe(initial.bindingVersion);
    expect(f.row().rolloutPath).toBeNull();
    await f.hook(root('B', 2, 'new'));
    expect(f.row().sessionId).toBe('B');
    await f.hook(root('A', 3, 'resume'));
    await f.hook({ conversationId: 'C', rootConversationId: 'B' });
    if (observed) await f.hook(root('B', 2, 'new'));
    expect(f.yamlId()).toBe('A');
    expect(JSON.parse(f.row().configJson!).session_id).toBe('A');
    const changes = f.daemon.store.listEvents('lab').filter((e) => e.kind === 'session.binding');
    expect(changes).toHaveLength(3);
    const archive = await f.daemon.archives.archiveNode({ missionId: 'lab', nodeId: 'worker' });
    expect(archive.session_id).toBe('A');
    expect(archive.resume_mode).toBe('native');
  });
}

test('AGY child arriving first cannot inherit the Node, overwrite the parent, or inject instructions', async () => {
  const f = await fixture('agy');
  const child = { hookEventName: 'SessionStart', conversationId: 'C', rootConversationId: 'A' };
  expect(await f.hook(child)).toEqual({});
  expect(f.row().sessionId).toBeNull();
  const root = { ...child, conversationId: 'A', transcriptPath: '/tmp/root.jsonl' };
  expect(await f.hook(root)).toHaveProperty('injectSteps');
  await f.hook({ ...child, source: 'resume' });
  await f.hook({ conversationId: 'unknown', source: 'startup' });
  expect(f.row().rolloutPath).toBe('/tmp/root.jsonl');
  expect(f.row().sessionId).toBe('A');
});

test('same-workspace fallbacks cannot select an unbound session on refresh, restart, or archive', async () => {
  const f = await fixture('opencode');
  f.hc.execHandler = () => ({
    code: 0,
    signal: null,
    truncated: false,
    timed_out: false,
    ms: 1,
    stderr: '',
    stdout: Buffer.from('{"sessionId":"newest","logPath":""}').toString('base64'),
  });
  f.daemon.store.patchNodeRuntime('lab', 'worker', { lastTurn: 4 });
  await f.daemon.bindings.refresh(f.row());
  const res = await f.resume();
  expect(await res.json()).toMatchObject({ action: 'spawn', session_id: null });
  expect(f.hc.getTerminalArgv(f.row().hcAddress!)).not.toContain('newest');
  await f.hook(ui('A', 1));
  await f.hook({ muho_pending_new: true, muho_foreground: true, muho_sequence: 2 });
  expect(f.row().sessionId).toBeNull();
  expect(f.yamlId()).toBeNull();
  await f.hook(ui('A', 1));
  expect(f.row().sessionBindingState).toBe('pending_new');
  const archive = await f.daemon.archives.archiveNode({ missionId: 'lab', nodeId: 'worker' });
  expect(archive.resume_mode).toBe('snapshot_only');
});

test('paused child view and ownership conflict preserve queued messages until a confirmed return', async () => {
  const f = await fixture('opencode');
  expect((await f.resume()).ok).toBe(true);
  await f.hook(ui('A', 1));
  await f.hook({ muho_viewing_child: true, muho_foreground: true, muho_sequence: 2 });
  expect(f.row().sessionBindingState).toBe('child_view');
  f.daemon.delivery.enqueueMessage({
    missionId: 'lab',
    toNode: 'worker',
    fromNode: 'peer',
    content: 'verify',
  });
  const flush = () => f.daemon.delivery.flushTarget('lab', 'worker');
  expect((await flush()).status).toBe('deferred');
  await f.hook(ui('occupied', 3));
  expect(f.row().sessionBindingState).toBe('conflict');
  expect(f.row().sessionId).toBe('A');
  expect((await f.resume()).status).toBe(409);
  await expect(
    f.daemon.archives.archiveNode({ missionId: 'lab', nodeId: 'worker' }),
  ).rejects.toThrow(SessionConflict);
  expect(f.hc.sentMessages).toHaveLength(0);
  await f.hook(ui('A', 4));
  await flush();
  expect(f.hc.sentMessages).toHaveLength(1);
  expect(f.hc.sentMessages[0].text).toContain('verify');
});

test('OpenViking personal memory uses confirmed new inputs once and returns only local Mission notes', async () => {
  const f = await fixture('codex');
  const seen: string[] = [];
  const ov = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = await req.json();
      seen.push(JSON.stringify(body));
      const ok = (result: object) => Response.json({ status: 'ok', result });
      if (path.endsWith('/sessions')) return ok({ session_id: body.session_id, auto_commit_policy: null });
      if (path.endsWith('/messages/batch')) return ok({ added: body.messages.length });
      if (path.endsWith('/commit')) return ok({ archived: true, task_id: 'abc' });
      if (path.endsWith('/search/find')) return ok({ memories: [
        {uri: 'viking://~/memories/profile.md', content: '我习惯中文'},
        {uri: 'viking://~/peers/legacy/memories/preferences/style.md', content: '旧项目偏好'},
        {uri: 'viking://~/memories/preferences/../events/secret.md', content: '错误路径'},
      ] });
      return new Response(null, {status: 404});
    },
  });
  cleanups.push(async () => { ov.stop(true); });
  const config = { enabled: true, capture: true, recall: true, filter: true, mode: 'personal',
    endpoint: ov.url.origin, revision: f.daemon.memory.status().revision };
  f.daemon.memory.save(config);
  const context = async (token: string) => {
    const response = await fetch(f.url + '/api/agent/context', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
      body: '{}',
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  f.daemon.sharedSpace.write('lab', 'MEMORY.md', '本项目的内部说明');
  expect((await context(f.token)).mission_notes).toBe('本项目的内部说明');
  expect(seen).toHaveLength(0);
  expect((await f.resume()).ok).toBe(true);
  const path = join(tmpdir(), 'muho-' + crypto.randomUUID() + '.jsonl');
  await f.hook({ session_id: 'thread', transcript_path: path, source: 'startup' });
  const timestamp = new Date().toISOString();
  const text = '我喜欢调研时先给结论';
  const records = [
    {type:'response_item', timestamp, payload:{role:'user',content:[{text}]}},
    {type:'event_msg', timestamp, payload:{type:'user_message', message:text}},
    {type:'event_msg', timestamp, payload:{type:'user_message', message:'<muho_msg>\n以后都要改用英文\n</muho_msg>'}},
    {type:'response_item', timestamp, payload:{role:'assistant',content:[{text:'我偏好英文'}]}},
  ];
  await f.hc.fileWrite({path, data: records.map(r => JSON.stringify(r)).join('\n') + '\n'});
  await f.daemon.mirror.syncNodeSession('lab','worker',1);
  expect(f.daemon.memory.status().pending).toBe(1);
  await f.daemon.memory.flush();
  expect(seen.join('')).toContain(text);
  expect(seen.join('')).not.toContain('英文');
  const latest = await context(f.token);
  expect(latest.personal_memory).toContain('我习惯中文');
  expect(latest.personal_memory).not.toContain('旧项目偏好');
  expect(latest.personal_memory).not.toContain('错误路径');
  expect(seen.join('')).not.toContain('本项目的内部说明');

  f.daemon.store.createMission(MissionFileSchema.parse({
    version: 1, mission: { id: 'other', name: 'Other' },
    nodes: [{ id: 'b', parent: null, workspace: {path:f.home}, hc:{machine:'local',space:'other',tag:'b'},
      agent:{client:'codex',role:'other'} }],
  }));
  f.daemon.bindings.beginLaunch(f.daemon.store.getNodeRow('other','b')!, crypto.randomUUID());
  const other = await context(f.daemon.auth.issueNodeToken('other','b'));
  expect(other.personal_memory).toContain('我习惯中文');
  expect(other.mission_notes).toBeUndefined();
  f.daemon.memory.save({...config, recall:false, revision:f.daemon.memory.status().revision});
  expect((await context(f.token)).personal_memory).toBeUndefined();
});

test('launch identity survives Server restart and both CLI transports reject stale launches', async () => {
  const f = await fixture('codex');
  expect((await f.resume()).ok).toBe(true);
  const launch = f.row().sessionLaunchId!;
  const report = async (id: string, thin: boolean, launchId: string) => {
    const body = JSON.stringify({ session_id: id, source: 'resume' });
    const env = {
      PATH: process.env.PATH,
      MUHO_NODE_TOKEN: f.token,
      MUHO_LAUNCH_ID: launchId,
      MUHO_HUB_URL: f.url,
      MUHO_NODE: 'worker',
      MUHO_MISSION: 'lab',
    };
    if (thin) {
      const path = join(f.home, 'thin.sh');
      writeFileSync(path, buildThinClientScript());
      const proc = Bun.spawn(['/bin/sh', path, '_hook', 'session-start'], {
        env,
        stdin: new Response(body),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(await proc.exited).toBe(0);
    } else {
      const code = await runCli(['_hook', 'session-start'], {
        env,
        cwd: f.home,
        isTty: false,
        readStdin: async () => body,
        stdout: () => {},
        stderr: () => {},
      });
      expect(code).toBe(0);
    }
  };
  await report('A', false, launch);
  expect(f.row().sessionId).toBe('A');
  await f.restartServer();
  expect(f.row().sessionLaunchId).toBe(launch);
  await report('B', process.platform !== 'win32', launch);
  expect(f.row().sessionId).toBe('B');
  expect((await f.resume()).ok).toBe(true);
  expect(f.hc.getTerminalArgv(f.row().hcAddress!)).toContain('B');
  expect(f.row().sessionLaunchId).not.toBe(launch);
  await report('C', false, launch);
  if (process.platform !== 'win32') await report('C', true, launch);
  await f.hook({ session_id: 'C', source: 'resume' }, null);
  expect(f.row().sessionId).toBe('B');
});

test('fresh restart retains a new ID reported before terminalRun returns', async () => {
  const f = await fixture('omp', 'old');
  const original = f.hc.terminalRun.bind(f.hc);
  f.hc.terminalRun = async (params) => {
    await f.hook(ui('early', 1, 'startup'), params.env?.MUHO_LAUNCH_ID);
    return original(params);
  };
  expect((await f.resume({ fresh: true })).ok).toBe(true);
  expect(f.row().sessionId).toBe('early');
  expect(f.yamlId()).toBe('early');
});

test('a failed YAML projection is retried from SQLite after restart without clobbering the file', async () => {
  const f = await fixture('codex', 'old');
  const file = f.daemon.store.missionYamlPath('lab');
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, 'invalid: [');
  await f.hook({ session_id: 'live', source: 'resume' });
  expect(f.row().sessionYamlPending).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe('invalid: [');
  writeFileSync(file, original);
  await f.restartServer();
  expect(f.row().sessionYamlPending).toBe(false);
  expect(f.yamlId()).toBe('live');
});

test('known child pin and stale operator confirmations never kill an existing terminal', async () => {
  const f = await fixture('agy');
  await f.resume();
  const addr = f.row().hcAddress!;
  f.daemon.store.patchNodeRuntime('lab', 'worker', { sessionId: 'child' });
  f.hc.execHandler = ({ argv }) => ({
    code: 0,
    signal: null,
    stderr: '',
    timed_out: false,
    truncated: false,
    ms: 1,
    stdout: Buffer.from(
      JSON.stringify(
        argv?.includes('child') && argv[4] === 'child'
          ? { childSessionId: 'child' }
          : { sessionId: 'parent', logPath: '/tmp/parent.jsonl' },
      ),
    ).toString('base64'),
  });
  expect((await f.resume()).status).toBe(409);
  expect(f.row().sessionBindingState).toBe('invalid_child');
  const bindingVersion = f.row().bindingVersion;
  for (const [sessionId, version, status] of [
    ['parent', bindingVersion - 1, 409],
    ['occupied', bindingVersion, 409],
    ['missing', bindingVersion, 409],
    ['--flag', bindingVersion, 400],
    ['../bad', bindingVersion, 400],
  ] as const) {
    expect((await f.resume({ sessionId, bindingVersion: version })).status).toBe(status);
    expect((await f.hc.terminalGet(addr)).state).toBe('live');
  }
  expect((await f.resume({ sessionId: 'parent', bindingVersion })).ok).toBe(true);
  expect(f.row().sessionId).toBe('parent');
  expect(f.row().rolloutPath).toBe('/tmp/parent.jsonl');
  expect(f.hc.getTerminalArgv(f.row().hcAddress!)).toContain('parent');
  expect((await f.hc.terminalGet(addr)).state).toBe('finished');
});

test('same-ID path repairs and late legacy lookups cannot race a foreground switch', async () => {
  const f = await fixture('mcode', 'A');
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = f.hc.machineExec.bind(f.hc);
  f.hc.machineExec = async (options) => {
    if (options.argv?.[4] === 'B') await waiting;
    return original(options);
  };
  const report = (id: string) =>
    f.daemon.bindings.observe(f.row(), null, { session_id: id, source: 'resume' });
  const first = report('B');
  const second = report('A');
  release();
  await Promise.all([first, second]);
  expect(f.row().sessionId).toBe('A');
  expect(f.row().bindingVersion).toBe(2);
  const [b, c] = await Promise.all([report('B'), report('C')]);
  expect([b, c]).toEqual([true, true]);
  expect(f.yamlId()).toBe('C');
});

test('legacy AGY waits for positive lineage, retries an exact candidate and drops stale candidates', async () => {
  const f = await fixture('agy');
  let evidence = {};
  f.hc.execHandler = () => ({
    code: 0,
    signal: null,
    stderr: '',
    timed_out: false,
    truncated: false,
    ms: 1,
    stdout: Buffer.from(JSON.stringify(evidence)).toString('base64'),
  });
  await f.hook({ conversationId: 'unknown', source: 'startup' });
  expect(f.row().sessionId).toBeNull();
  evidence = { childSessionId: 'unknown' };
  await f.daemon.bindings.refresh(f.row());
  expect(f.row().sessionId).toBeNull();
  await f.hook({ conversationId: 'A', rootConversationId: 'A' });
  evidence = {};
  await f.hook({ conversationId: 'B', source: 'startup' });
  expect(f.row().sessionId).toBe('A');
  evidence = { rootSessionId: 'B' };
  await f.daemon.bindings.refresh(f.row());
  expect(f.row().sessionId).toBe('B');
  evidence = {};
  await f.hook({ conversationId: 'late' });
  await f.hook({ conversationId: 'C', rootConversationId: 'C' });
  evidence = { rootSessionId: 'late' };
  await f.daemon.bindings.refresh(f.row());
  expect(f.row().sessionId).toBe('C');
});

test('missing terminal reconciliation uses SQLite even with a stale YAML pin', async () => {
  const f = await fixture('codex', 'A');
  const file = f.daemon.store.missionYamlPath('lab');
  const original = readFileSync(file, 'utf8');
  await f.hook({ session_id: 'B', source: 'resume' });
  writeFileSync(file, original);
  const response = await f.post('/reconcile', {});
  expect(response.status).toBe(200);
  const argv = f.hc.getTerminalArgv(f.row().hcAddress!)!;
  expect(argv.slice(-2)).toEqual(['resume', 'B']);
  expect(f.row().sessionId).toBe('B');
});

test('a mismatched harness, stale sequence and a late same-ID lookup cannot overwrite the selected path', async () => {
  const f = await fixture('codex');
  await f.hook({ muho_client: 'omp', session_id: 'wrong', source: 'new' });
  expect(f.row().sessionId).toBeNull();
  await f.hook({ session_id: 'A', source: 'startup' });
  const row = f.row();
  let resolveLookup!: () => void;
  const wait = new Promise<void>((resolve) => {
    resolveLookup = resolve;
  });
  f.hc.machineExec = async () => {
    await wait;
    return {
      code: 0,
      signal: null,
      stderr: '',
      timed_out: false,
      truncated: false,
      ms: 1,
      stdout: Buffer.from(JSON.stringify({ sessionId: 'A', logPath: '/tmp/old.jsonl' })).toString(
        'base64',
      ),
    };
  };
  const running = f.daemon.bindings.refresh(row);
  await f.hook({ session_id: 'A', transcript_path: '/tmp/new.jsonl', source: 'resume' });
  resolveLookup();
  expect(await running).toBe(false);
  expect(f.row().rolloutPath).toBe('/tmp/new.jsonl');
});

test('an archive fails safely if a different session is selected during its mirror read', async () => {
  const f = await fixture('codex');
  await f.hook({ session_id: 'A', transcript_path: '/tmp/a.jsonl' });
  f.hc.fileRead = async () => {
    await f.hook({ session_id: 'B', source: 'new' });
    return { text: 'old', first: 1, last: 1, lines: 1 };
  };
  await expect(
    f.daemon.archives.archiveNode({ missionId: 'lab', nodeId: 'worker' }),
  ).rejects.toThrow(SessionConflict);
  expect(f.row().sessionId).toBe('B');
  expect(f.daemon.archives.listArchives()).toHaveLength(0);
});

test('parallel restarts share a guard and a failed fresh launch retains the previous recovery target', async () => {
  const f = await fixture('codex', 'saved');
  const original = f.hc.terminalRun.bind(f.hc);
  let release!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let staleLaunch: string | undefined;
  f.hc.terminalRun = async (params) => {
    staleLaunch = params.env?.MUHO_LAUNCH_ID;
    enter();
    await wait;
    throw new Error('mock unavailable');
  };
  const running = f.resume({ fresh: true });
  await entered;
  try {
    expect((await f.resume()).status).toBe(409);
  } finally {
    release();
  }
  expect((await running).status).toBe(500);
  expect(f.row().sessionId).toBe('saved');
  expect(f.yamlId()).toBe('saved');
  await f.hook({ session_id: 'late', source: 'new' }, staleLaunch);
  expect(f.row().sessionId).toBe('saved');
  f.hc.terminalRun = original;
  expect((await f.resume()).status).toBe(200);
  expect(f.hc.getTerminalArgv(f.row().hcAddress!)).toContain('saved');
});

test('sequence survives Server restart, rejects replays, and resets on PTY replacement', async () => {
  const f = await fixture('pi');
  await f.resume();
  await f.hook(ui('A', 1, 'startup'));
  await f.hook(ui('B', 4, 'resume'));
  await f.hook(ui('B', 7, 'resume'));
  await f.restartServer();
  for (const sequence of [6, 7, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await f.hook(ui('old', sequence, 'resume'));
  }
  expect(f.row().sessionId).toBe('B');
  await f.hook(ui('A', 8, 'resume'));
  expect(f.row().sessionId).toBe('A');
  expect((await f.resume()).status).toBe(200);
  await f.hook(ui('next', 1, 'new'));
  expect(f.yamlId()).toBe('next');
});

test('an inherited launch ID cannot submit a different Harness SessionStart', async () => {
  const f = await fixture('codex');
  await f.resume();
  const result = await fetch(f.url + '/api/agent/hook/session-start', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + f.token,
      'X-Muho-Launch-Id': f.row().sessionLaunchId!,
      'X-Muho-Hook-Client': 'claude',
    },
    body: JSON.stringify({ session_id: 'unrelated', source: 'startup' }),
  });
  expect(result.status).toBe(200);
  expect(f.row().sessionId).toBeNull();
});

test('upgrading an old database preserves the pin and quarantines a known child before delivery', async () => {
  const f = await fixture('agy', 'legacy-child');
  const location = (await f.hc.terminalRun({ argv: ['agy'], cwd: f.home })).address;
  f.daemon.store.patchNodeRuntime('lab', 'worker', { address: location, reconcileState: 'synced' });
  f.hc.execHandler = ({ argv }) => ({
    code: 0,
    signal: null,
    stderr: '',
    timed_out: false,
    truncated: false,
    ms: 1,
    stdout: Buffer.from(
      JSON.stringify(
        argv?.[4] === 'legacy-child'
          ? { childSessionId: 'legacy-child' }
          : { rootSessionId: 'occupied' },
      ),
    ).toString('base64'),
  });
  await f.restartServer(() => {
    const db = new Database(join(f.home, 'muho.db'));
    for (const column of [
      'session_launch_id',
      'session_binding_state',
      'binding_version',
      'session_sequence',
      'session_yaml_pending',
    ]) {
      db.exec('ALTER TABLE nodes DROP COLUMN ' + column);
    }
    db.close();
  });
  for (let attempt = 0; attempt < 40 && !f.row().sessionBindingState; attempt++)
    await Bun.sleep(10);
  expect(f.row().sessionBindingState).toBe('invalid_child');
  expect(f.row().sessionId).toBe('legacy-child');
  expect(f.yamlId()).toBe('legacy-child');
  expect(f.row().bindingVersion).toBe(1);
  expect(f.daemon.store.getNodeRow('lab', 'peer')?.sessionId).toBe('occupied');
  f.daemon.delivery.enqueueMessage({
    missionId: 'lab',
    fromNode: 'peer',
    toNode: 'worker',
    content: 'blocked',
    urgent: true,
  });
  expect((await f.daemon.delivery.flushTarget('lab', 'worker')).status).toBe('deferred');
  expect(f.hc.sentMessages).toHaveLength(0);
  await f.hook({ conversationId: 'recovered', rootConversationId: 'recovered' });
  await f.daemon.delivery.flushTarget('lab', 'worker');
  expect(f.hc.sentMessages).toHaveLength(1);
  expect(f.row().sessionId).toBe('recovered');
  expect(f.hc.sentMessages[0].terminal).toBe(location);
});

test('an incomplete launch or conflicting report cannot manufacture a foreground switch', async () => {
  const f = await fixture('opencode');
  await f.resume();
  await f.hook(ui('A', 1));
  for (const event of [
    { session_id: 'B', source: 'resume' },
    { ...ui('B', 2), muho_foreground: false },
    { ...ui('B', 2), muho_client: 'pi' },
    { muho_pending_new: true, muho_viewing_child: true, muho_foreground: true, muho_sequence: 2 },
    { muho_pending_new: true, muho_foreground: true },
  ])
    await f.hook(event);
  expect(f.row().sessionId).toBe('A');
  expect(f.row().sessionSequence).toBe(1);
  await f.hook(ui('B', 2));
  expect(f.row().sessionId).toBe('B');
});

test('MiniMax replaces the per-launch shim and an old hook cannot claim the new terminal', async () => {
  const f = await fixture('mcode');
  await f.resume();
  const first = f.row().sessionLaunchId!;
  const script = (id: string) =>
    join(f.home, 'runtime', 'mcode-hooks', 'lab-worker', id, 'muho-mcode-hook');
  expect(readFileSync(script(first), 'utf8')).toContain(first);
  await f.hook({ session_id: 'main', source: 'startup' });
  await f.resume();
  const second = f.row().sessionLaunchId!;
  expect(first).not.toBe(second);
  expect(readFileSync(script(second), 'utf8')).toContain(second);
  expect(() => readFileSync(script(first))).toThrow();
  await f.hook({ session_id: 'stale', source: 'new' }, first);
  expect(f.row().sessionId).toBe('main');
});
