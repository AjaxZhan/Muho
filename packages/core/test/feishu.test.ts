import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventDispatcher, LoggerLevel } from '@larksuiteoapi/node-sdk';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { MuhoDaemon } from '../src/daemon/server.ts';
import {
  type Connection,
  type FeishuTransport,
  readBinding,
  sdkTransport,
} from '../src/feishu/transport.ts';
import { evaluatePreToolUseCommand } from '../src/harnesses/codex-assets.ts';
import { SUPERAGENT_OPERATOR_ID } from '../src/superagent/superagent-service.ts';

const config = {
  enabled: true as const,
  app_id: 'cli_0123456789abcdef',
  tenant_key: 'tenant',
  open_id: 'ou_operator',
  app_secret: 'mock-only-value',
};
const chat = 'oc_private';
function message(id: string, text = id, parent?: string) {
  return {
    event_type: 'im.message.receive_v1',
    app_id: config.app_id,
    tenant_key: config.tenant_key,
    sender: {
      sender_type: 'user',
      tenant_key: config.tenant_key,
      sender_id: { open_id: config.open_id },
    },
    message: {
      chat_type: 'p2p',
      chat_id: chat,
      message_id: `om_${id}`,
      message_type: 'text',
      content: JSON.stringify({ text }),
      parent_id: parent,
    },
  };
}

class Platform implements FeishuTransport {
  starts = 0;
  closes = 0;
  connection: Connection = 'connected';
  loseResponse = false;
  sent: { uuid: string; parent: string; text: string; id: string }[] = [];
  attempts: string[] = [];
  receive!: (raw: unknown) => Promise<void>;
  start(receive: (raw: unknown) => Promise<void>) {
    this.starts++;
    this.receive = receive;
  }
  state() {
    return this.connection;
  }
  close() {
    this.closes++;
  }
  async reply(parent: string, text: string, uuid: string) {
    this.attempts.push(uuid);
    const id = `om_reply_${uuid}`;
    if (!this.sent.some((item) => item.uuid === uuid)) this.sent.push({ parent, text, id, uuid });
    if (this.loseResponse) throw new Error(config.app_secret);
    return { id, chat };
  }
}

let home: string;
let daemon: MuhoDaemon;
afterEach(async () => {
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
});

async function setup(enabled = true) {
  home = mkdtempSync(join(tmpdir(), 'muho-feishu-'));
  const file = join(home, 'feishu.json');
  if (enabled) writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  const platform = new Platform();
  const hc = new MockHcClient();
  const router = await hc.terminalRun({
    cwd: home,
    labels: { 'muho.operator_id': SUPERAGENT_OPERATOR_ID },
  });
  const nodes = [await hc.terminalRun({ cwd: home }), await hc.terminalRun({ cwd: home })];
  const start = async () => {
    daemon = new MuhoDaemon({
      hc,
      muhoHome: home,
      enableBackgroundLoops: false,
      feishuTransport: platform,
      headless: true,
      superagentCallbackBatchMs: 0,
    });
    return daemon.start(0);
  };
  let info = await start();
  daemon.superagent.ensureOperatorRow();
  daemon.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, {
    hcAddress: router.address,
    hcStatus: 'idle',
  });
  const ids = ['alpha', 'beta'];
  daemon.store.createMission(
    MissionFileSchema.parse({
      version: 1,
      mission: { id: 'demo', name: 'Demo' },
      nodes: ids.map((id, i) => ({
        id,
        parent: null,
        hc: { machine: 'local', space: 'demo', tag: id, address: nodes[i].address },
        workspace: { path: home, isolation: 'none' },
        agent: { client: 'codex', session_id: `session-${id}`, role: 'developer' },
      })),
    }),
  );
  ids.forEach((id, i) => {
    daemon.store.patchNodeRuntime('demo', id, {
      address: nodes[i].address,
      hcStatus: 'idle',
      lastTurn: 0,
      reconcileState: 'synced',
    });
  });
  const api = (path: string, body?: object, token = info.token) =>
    fetch(`${info.url}/api/${path}`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    });
  const ask = async () => {
    const response = await api(
      'agent/ask-human',
      { title: '选择', summary: 'private log', question: '选哪种方案？', options: ['甲', '乙'] },
      daemon.auth.issueNodeToken('demo', 'alpha'),
    );
    expect(response.status).toBe(201);
    return ((await response.json()) as { item: { id: string } }).item.id;
  };
  const restart = async () => {
    await daemon.stop();
    info = await start();
  };
  const entries = () => daemon.superagent.listEntries();
  const users = () => entries().filter((entry) => entry.role === 'user');
  const writes = () => hc.sentMessages.filter((item) => item.terminal === router.address);
  const ready = async () => {
    router.status = { state: 'idle' };
    await daemon.superagent.onRuntimeTransition('idle', 'idle');
  };
  const dispatch = async (origin: string, node = 'alpha') => {
    const action = daemon.superagent.dispatch(
      daemon.delivery,
      {
        missionId: 'demo',
        toNode: node,
        fromNode: 'operator:superagent',
        content: `private work ${node}`,
      },
      [origin],
    );
    await daemon.delivery.flushTarget('demo', node);
    return action;
  };
  const flush = async (count = 1) => {
    for (let i = 0; i < count; i++) await daemon.feishu.flush();
  };
  const transcript: string[] = [];
  const ingest = (...turns: [string, string, string?][]) => {
    for (const [role, text, phase] of turns)
      transcript.push(
        JSON.stringify({ type: 'response_item', payload: { role, phase, content: [{ text }] } }),
      );
    return daemon.superagent.ingestRawTranscript('codex', transcript.join('\n'));
  };
  return {
    platform,
    file,
    hc,
    router,
    api,
    ask,
    restart,
    entries,
    users,
    writes,
    ready,
    dispatch,
    flush,
    ingest,
  };
}

test('a verified task from a Feishu DM replies once to its own message after restart', async () => {
  const { platform, router, ready, users, flush, restart, entries } = await setup();
  router.status = { state: 'working' };
  await platform.receive(message('report', '检查拓扑图'));
  await ready();
  const input = users()[0];
  const task = await daemon.tasks.route({
    entryId: input.id,
    missionId: 'demo',
    nodeId: 'alpha',
    goal: '检查拓扑图',
    acceptance: '列出结论与验证结果',
  });
  await daemon.delivery.flushTarget('demo', 'alpha');
  await flush(2);
  expect(platform.sent.map((sent) => sent.parent)).toEqual(['om_report']);
  expect(
    daemon.superagent.onMissionNodeSettled({
      missionId: 'demo',
      nodeId: 'alpha',
      reason: 'turn_completed',
      turn: 1,
    }),
  ).toBe(true);
  const proof = {
    roundId: task.roundId,
    conclusion: '拓扑图检查通过',
    evidence: '50 节点坐标稳定',
    coveredEntryIds: [input.id],
  };
  await daemon.tasks.action('verify', proof);
  await daemon.tasks.action('verify', proof);
  const result = entries().find((entry) => entry.content.includes(proof.conclusion));
  expect(result?.reply_to_id).toBe(input.id);
  await restart();
  await flush(3);
  expect(platform.sent).toHaveLength(2);
  const answer = platform.sent[1];
  expect(answer.parent).toBe('om_report');
  expect(answer.text).toContain(proof.conclusion);
  expect(answer.text).toContain(proof.evidence);
  await platform.receive(message('followup', '补测 100 节点', answer.id));
  expect(users().at(-1)?.reply_to_id).toBe(result!.id);
});

test('a follow-up holds a pending task report and sends the new round only to the latest request', async () => {
  const { platform, router, ready, users, flush, hc } = await setup();
  router.status = { state: 'working' };
  await platform.receive(message('A', '检查布局'));
  await ready();
  const first = await daemon.tasks.route({
    entryId: users()[0].id,
    missionId: 'demo',
    nodeId: 'alpha',
    goal: '检查布局',
    acceptance: '给出证据',
  });
  await daemon.delivery.flushTarget('demo', 'alpha');
  await flush();
  const settle = async (turn: number, task: typeof first, conclusion: string) => {
    daemon.superagent.onMissionNodeSettled({
      missionId: 'demo',
      nodeId: 'alpha',
      turn,
      reason: 'turn_completed',
    });
    await daemon.tasks.action('verify', {
      roundId: task.roundId,
      conclusion,
      evidence: '检查完成',
      coveredEntryIds: task.originEntryIds,
    });
  };
  router.status = { state: 'working' };
  await settle(1, first, '旧结论');
  await platform.receive(message('C', '补测窄窗口', platform.sent[0].id));
  await flush();
  expect(platform.sent).toHaveLength(1);
  router.status = { state: 'idle' };
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  const node = daemon.store.getNodeRow('demo', 'alpha')!;
  hc.setTerminalStatus(node.hcAddress!, { state: 'idle' });
  const next = await daemon.tasks.route({
    entryId: users().at(-1)!.id,
    goal: '补测窄窗口',
    acceptance: '检查两种宽度',
  });
  expect(next.cardId).toBe(first.cardId);
  await daemon.delivery.flushTarget('demo', 'alpha');
  await settle(2, next, '新版结论');
  await flush(5);
  expect(platform.sent.map((m) => m.parent)).toEqual(['om_A', 'om_C', 'om_C']);
  expect(platform.sent.at(-1)?.text).toContain('新版结论');
  expect(
    daemon.superagent.checkTaskReply(
      first.roundId,
      daemon.superagent.listEntries().find((e) => e.content.includes('旧结论'))!.id,
    ),
  ).toBe('superseded');
});

test('Server private binding defaults off and rejects insecure files, links and malformed credentials', async () => {
  const { file, platform, restart, api } = await setup(false);
  expect(platform.starts).toBe(0);
  expect(daemon.feishu.status().state).toBe('disabled');
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  chmodSync(file, 0o644);
  await restart();
  expect(daemon.feishu.status().state).toBe('invalid_config');
  expect(platform.starts).toBe(0);
  chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify({ ...config, app_id: 'cli_invalid' }));
  expect(() => readBinding(home)).toThrow('Invalid Feishu');
  writeFileSync(file, `bad ${config.app_secret}`);
  expect(() => readBinding(home)).toThrow('Invalid Feishu');
  rmSync(file);
  writeFileSync(`${file}.other`, JSON.stringify(config), { mode: 0o600 });
  symlinkSync(`${file}.other`, file);
  expect(() => readBinding(home)).toThrow();
  expect(evaluatePreToolUseCommand('cat $MUHO_HOME/feishu.json').allowed).toBe(false);
  expect(await (await api('ui/superagent/state')).text()).not.toContain(config.app_secret);
  const sdk = await sdkTransport(config);
  expect(sdk.state()).toBe('idle');
  sdk.close();
});

test('SDK envelope, app, tenant, sender, private chat and text checks precede storage and Router', async () => {
  const { platform, entries, writes, ready, file, api, hc } = await setup();
  const sample = message('A');
  const { sender, message: body, ...header } = sample;
  const rejected = [
    null,
    {},
    { ...sample, app_id: 'cli_other' },
    { ...sample, tenant_key: 'other' },
    { ...sample, event_type: 'other' },
    { ...sample, sender: { ...sender, sender_type: 'app' } },
    { ...sample, sender: { ...sender, tenant_key: 'other' } },
    { ...sample, sender: { ...sender, sender_id: { open_id: 'ou_other' } } },
    ...[
      { chat_type: 'group' },
      { message_type: 'image' },
      { content: 'null' },
      { content: '[]' },
      { content: '{' },
      { message_id: '' },
      { content: '{"text":" "}' },
      { parent_id: 'om_unknown' },
    ].map((fields) => ({ ...sample, message: { ...body, ...fields } })),
  ];
  for (const raw of rejected) await platform.receive(raw);
  expect(entries()).toHaveLength(0);
  expect(writes()).toHaveLength(0);
  expect(daemon.dbHandle.sqlite.query('SELECT * FROM feishu_inbound').all()).toHaveLength(0);
  const dispatcher = new EventDispatcher({ loggerLevel: LoggerLevel.error }).register({
    'im.message.receive_v1': platform.receive,
  });
  await dispatcher.invoke(
    {
      schema: '2.0',
      header,
      event: { sender, message: { ...body, content: JSON.stringify({ text: config.app_secret }) } },
    },
    { needCheck: false },
  );
  await platform.receive({
    ...sample,
    message: { ...body, message_id: 'om_another', chat_id: 'oc_other' },
  });
  await ready();
  expect(entries().map((e) => e.content)).toEqual(['[REDACTED]']);
  expect(writes()).toHaveLength(1);
  expect(JSON.stringify(hc.sentMessages)).not.toContain(config.app_secret);
  expect(daemon.dbHandle.sqlite.serialize().includes(Buffer.from(config.app_secret))).toBe(false);
  const state = await (await api('ui/superagent/state')).text();
  expect(state).toContain('"connected"');
  expect(state).not.toContain(config.app_secret);
  expect(state).not.toContain(config.open_id);
  const preview = await api(
    `ui/missions/demo/files/read?scope=node:alpha&external_path=${encodeURIComponent(file)}`,
  );
  expect(preview.status).toBe(403);
});

test('A/B interleaving, duplicate A, B first, receipt and result references across restarts and Router epochs', async () => {
  const { platform, router, ready, dispatch, users, entries, writes, ingest, flush, restart, api } =
    await setup();
  router.status = { state: 'working' };
  await Promise.all(['A', 'B', 'A'].map((id) => platform.receive(message(id))));
  await ready();
  const [a, b] = users();
  expect(users()).toHaveLength(2);
  expect(a.focus_mission_id).toBeNull();
  expect(a.meta.source).toMatch(/^feishu:/);
  const first = await dispatch(a.id);
  await dispatch(b.id, 'beta');
  await flush(2);
  expect(platform.sent.map((x) => x.parent)).toEqual(['om_A', 'om_B']);
  const receipt = platform.sent[0];
  expect(receipt.text).not.toContain('private work');
  const snapshot = await (await api('ui/superagent/entries')).text();
  expect(snapshot).toContain(first.entry_id);
  expect(snapshot).toContain('alpha');
  for (const [node, id] of [
    ['beta', 'B'],
    ['alpha', 'A'],
  ]) {
    expect(
      daemon.superagent.onMissionNodeSettled({
        missionId: 'demo',
        nodeId: node,
        reason: 'turn_completed',
        turn: 1,
      }),
    ).toBe(true);
    await ready();
    const event = entries().find((e) => e.kind === 'delegation_event' && e.focus_node_id === node);
    if (!event) throw new Error('Missing delegation event');
    const text = `[reply_to=${event.id}] verified ${id}`;
    ingest(
      ['user', writes().at(-1)?.text ?? ''],
      ['assistant', text, 'final_answer'],
      ['assistant', text, 'final_answer'],
    );
    await flush(2);
  }
  expect(platform.sent.slice(2).map((x) => [x.parent, x.text])).toEqual([
    ['om_B', 'verified B'],
    ['om_A', 'verified A'],
  ]);
  const result = entries().find((e) => e.content === 'verified B');
  if (!result) throw new Error('Missing B result');
  await restart();
  daemon.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, { sessionId: 'new-epoch' });
  await platform.receive(message('A'));
  await platform.receive(message('C', 'more A', receipt.id));
  await platform.receive(message('D', 'more B', platform.sent[2].id));
  await platform.receive(message('E', 'original', 'om_A'));
  expect(
    users()
      .slice(2)
      .map((e) => e.reply_to_id),
  ).toEqual([first.entry_id, result.id, a.id]);
  expect(users()[2].meta.referenced_origin_entry_ids).toEqual([a.id]);
  expect(daemon.delivery.listMessages('demo')).toHaveLength(2);
  expect(platform.starts).toBe(2);
  expect(platform.closes).toBe(1);
});

test('mixed and unrelated replies, tools, narration, silent callbacks and untagged text stay private', async () => {
  const { platform, router, ready, users, writes, ingest, flush } = await setup();
  router.status = { state: 'working' };
  await platform.receive(message('A'));
  await daemon.superagent.sendUserMessage({ text: 'private web' });
  await ready();
  const [a, b] = users();
  const tag = `[reply_to=${a.id}] `;
  ingest(
    ['user', writes()[0].text],
    ['assistant', `${tag}narration`, 'commentary'],
    ['assistant', `[reply_to=${b.id}] web`],
    ['assistant', `[reply_to=${a.id},${b.id}] mixed`],
    ['assistant', `${tag}[tool:trace]`],
    ['assistant', 'untagged'],
    ['assistant', `${tag}[SILENT_ACK]`],
    ['user', 'private operator action'],
    ['assistant', `${tag}unrelated`],
  );
  await flush(5);
  expect(platform.sent).toEqual([]);
});

test('failure to record either mapping rolls back its originating transaction', async () => {
  const { platform, entries, ready, users, writes, ingest, flush } = await setup();
  const db = daemon.dbHandle.sqlite;
  db.exec(
    "CREATE TRIGGER fail_in BEFORE INSERT ON feishu_inbound BEGIN SELECT RAISE(ABORT,'fault'); END",
  );
  await expect(platform.receive(message('A'))).rejects.toThrow();
  expect(entries()).toHaveLength(0);
  expect(db.query('SELECT 1 FROM superagent_prompts').all()).toHaveLength(0);
  db.exec('DROP TRIGGER fail_in');
  await platform.receive(message('A'));
  await ready();
  db.exec(
    "CREATE TRIGGER fail_out BEFORE INSERT ON feishu_outbox BEGIN SELECT RAISE(ABORT,'fault'); END",
  );
  expect(() =>
    ingest(['user', writes()[0].text], ['assistant', `[reply_to=${users()[0].id}] answer`]),
  ).toThrow();
  expect(entries()).toHaveLength(1);
  db.exec('DROP TRIGGER fail_out');
  ingest();
  await flush();
  expect(platform.sent[0].text).toBe('answer');
  expect(writes()).toHaveLength(1);
});

test('Claude tool output cannot claim a batch or suppress the later explicit answer', async () => {
  const { platform, ready, users, writes, flush } = await setup();
  await platform.receive(message('A'));
  await ready();
  const tag = `[reply_to=${users()[0].id}]`;
  const lines = [
    { type: 'user', message: { content: writes()[0].text } },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: `${tag} checking` },
          { type: 'tool_use', name: 'local' },
        ],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', content: '[muho_batch id=SAB-1234]' }] },
    },
  ];
  daemon.superagent.ingestRawTranscript(
    'claude',
    lines.map((line) => JSON.stringify(line)).join('\n'),
  );
  await flush();
  expect(platform.sent).toHaveLength(0);
  lines.push({ type: 'assistant', message: { content: `${tag} done` } });
  daemon.superagent.ingestRawTranscript(
    'claude',
    lines.map((line) => JSON.stringify(line)).join('\n'),
  );
  await flush();
  expect(platform.sent.map((item) => item.text)).toEqual(['done']);
});

test('rebinding cannot consume pending results, replay the same message or quote another identity', async () => {
  const { platform, file, ready, users, dispatch, writes, ingest, flush, restart } = await setup();
  await platform.receive(message('A'));
  await ready();
  await dispatch(users()[0].id);
  await flush();
  ingest(['user', writes()[0].text], ['assistant', `[reply_to=${users()[0].id}] old answer`]);
  writeFileSync(file, JSON.stringify({ ...config, open_id: 'ou_new' }));
  await restart();
  for (const raw of [message('A'), message('C', 'quote', platform.sent[0].id), message('D')]) {
    raw.sender.sender_id.open_id = 'ou_new';
    raw.message.chat_id = 'oc_new';
    await platform.receive(raw);
  }
  await flush();
  expect(platform.sent).toHaveLength(1);
  expect(users().map((item) => item.content)).toEqual(['A', 'D']);
  expect(users()[1].meta.source).not.toBe(users()[0].meta.source);
});

test('co-delivery from a second channel makes a node question ambiguous', async () => {
  const { platform, router, ready, users, dispatch, ask, flush, hc } = await setup();
  router.status = { state: 'working' };
  await platform.receive(message('A'));
  await daemon.superagent.sendUserMessage({ text: 'private' });
  await ready();
  const address = daemon.store.getNodeRow('demo', 'alpha')?.hcAddress;
  if (!address) throw new Error('missing node terminal');
  hc.setTerminalStatus(address, { state: 'working' });
  await dispatch(users()[0].id);
  await dispatch(users()[1].id);
  hc.setTerminalStatus(address, { state: 'idle' });
  await daemon.delivery.flushTarget('demo', 'alpha');
  await ask();
  await flush(3);
  expect(platform.sent.map((item) => item.parent)).toEqual(['om_A']);
  expect(platform.sent[0].text).not.toContain('选择');
});

test('lost acknowledgement reuses one UUID across reconnect and restart, expires into unconfirmed', async () => {
  const { platform, ready, users, writes, ingest, flush, restart } = await setup();
  await platform.receive(message('quick'));
  await ready();
  ingest(['user', writes()[0].text], ['assistant', `[reply_to=${users()[0].id}] answer`]);
  await daemon.feishu.start();
  expect(platform.starts).toBe(1);
  platform.connection = 'reconnecting';
  await flush();
  expect(platform.attempts).toHaveLength(0);
  platform.connection = 'connected';
  platform.loseResponse = true;
  await Promise.all([flush(), flush()]);
  expect(platform.attempts).toHaveLength(1);
  const old = platform.receive;
  await restart();
  await old(message('late'));
  expect(users()).toHaveLength(1);
  platform.loseResponse = false;
  daemon.dbHandle.sqlite.exec('UPDATE feishu_outbox SET retry_at=0');
  await flush();
  expect(platform.attempts).toEqual([platform.sent[0].uuid, platform.sent[0].uuid]);
  expect(platform.sent).toHaveLength(1);
  daemon.dbHandle.sqlite.exec(
    "UPDATE feishu_outbox SET status='queued',retry_at=0,first_attempt=1",
  );
  await flush();
  expect(platform.attempts).toHaveLength(2);
  expect(daemon.feishu.status().unconfirmed).toBe(1);
});

for (const first of ['web', 'feishu'])
  test(`one Inbox decision when ${first} answers first`, async () => {
    const { platform, ready, dispatch, users, ask, api, flush } = await setup();
    await platform.receive(message('A'));
    await ready();
    await dispatch(users()[0].id);
    const id = await ask();
    await flush(2);
    expect(platform.sent[1].text).toContain('选哪种方案');
    expect(platform.sent[1].text).not.toContain('private log');
    const decide = () => api(`ui/missions/demo/inbox/${id}/resolve`, { reply: 'web' });
    const quote = message('answer', 'feishu', platform.sent[1].id);
    if (first === 'web') expect((await decide()).status).toBe(200);
    await Promise.all([platform.receive(quote), platform.receive(quote)]);
    if (first === 'feishu') expect((await decide()).status).toBe(409);
    await flush(2);
    expect(daemon.subs.listInbox('demo', { includeResolved: true })[0].resolutionText).toBe(first);
    expect(daemon.delivery.listMessages('demo')).toHaveLength(2);
    expect(users()).toHaveLength(1);
    expect(platform.sent).toHaveLength(3);
    expect(platform.sent[2].text).toContain(first);
  });

test('stale question, native dialog and unrelated Inbox cannot inject a reply', async () => {
  const { platform, ready, dispatch, users, ask, flush } = await setup();
  await platform.receive(message('A'));
  await ready();
  await dispatch(users()[0].id);
  const id = await ask();
  daemon.subs.createInboxItem({
    missionId: 'demo',
    nodeId: 'beta',
    title: 'unrelated',
    fromAgent: true,
  });
  const native = daemon.subs.createInboxItem({
    missionId: 'demo',
    nodeId: 'alpha',
    kind: 'blocked_dialog',
    title: 'private',
    summary: 'login URL',
  });
  await flush(5);
  expect(platform.sent).toHaveLength(3);
  expect(platform.sent[2].text).toContain('终端');
  expect(platform.sent[2].text).not.toContain('login URL');
  await platform.receive(message('bad', 'yes', platform.sent[2].id));
  daemon.dbHandle.sqlite.run("UPDATE inbox_items SET question='changed' WHERE id=?", [id]);
  await platform.receive(message('stale', 'yes', platform.sent[1].id));
  expect(daemon.subs.listInbox('demo').map((i) => i.id)).toContain(native.id);
  expect(daemon.subs.listInbox('demo').find((i) => i.id === id)?.status).toBe('open');
  expect(daemon.delivery.listMessages('demo')).toHaveLength(1);
  expect(users()).toHaveLength(1);
});
