import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { runCli } from '../../cli/src/runner.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';
import { superagentPrompts, superagentTracks } from '../src/db/schema.ts';
import { SUPERAGENT_OPERATOR_ID } from '../src/superagent/superagent-service.ts';

let daemon: MuhoDaemon;
let home: string;
afterEach(async () => {
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
});

function line(role: 'user' | 'assistant', text: string) {
  return JSON.stringify({ type: 'response_item', payload: { role, content: [{ text }] } });
}

async function setup() {
  home = mkdtempSync(join(tmpdir(), 'muho-router-'));
  const hc = new MockHcClient();
  const router = await hc.terminalRun({
    cwd: home,
    labels: { 'muho.operator_id': SUPERAGENT_OPERATOR_ID },
  });
  const node = await hc.terminalRun({ cwd: home });
  const start = async () => {
    daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      superagentCallbackBatchMs: 10000,
    });
    return daemon.start(0);
  };
  let info = await start();
  daemon.superagent.ensureOperatorRow();
  daemon.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, {
    hcAddress: router.address,
    hcStatus: 'idle',
  });
  daemon.store.createMission(
    MissionFileSchema.parse({
      version: 1,
      mission: { id: 'demo', name: 'demo' },
      nodes: [
        {
          id: 'dev',
          parent: null,
          hc: { machine: 'local', space: 'demo', tag: 'dev', address: node.address },
          workspace: { path: home, isolation: 'none' },
          agent: { client: 'codex', session_id: 'worker-session', role: 'developer' },
        },
      ],
    }),
  );
  daemon.store.patchNodeRuntime('demo', 'dev', {
    address: node.address,
    hcStatus: 'idle',
    lastTurn: 0,
    reconcileState: 'synced',
  });
  async function cli(args: string[], routerMode = true, expected = 0) {
    const out: string[] = [];
    const errors: string[] = [];
    const code = await runCli(args, {
      cwd: home,
      env: { MUHO_HOME: home, ...(routerMode ? { MUHO_SUPERAGENT: '1' } : {}) },
      isTty: false,
      stdout: (s) => out.push(s),
      stderr: (s) => errors.push(s),
      readStdin: async () => '',
    });
    expect(code, errors.join('')).toBe(expected);
    return JSON.parse(out.join('') || '{}') as {
      entry_id: string;
      message_id: string;
      track_id: string;
      origin_entry_ids: string[];
    };
  }
  const send = (text: string, ids: string[], code = 0) =>
    cli(
      ['send', 'dev', text, '-m', 'demo', ...ids.flatMap((id) => ['--origin-entry-id', id])],
      true,
      code,
    );
  const input = (text: string, ...flags: string[]) =>
    cli(['superagent', 'send', text, ...flags], false);
  const post = (body: object) =>
    fetch(`${info.url}/api/ui/superagent/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const restart = async () => {
    await daemon.stop();
    info = await start();
  };
  const settle = (reason: 'blocked_confirmed' | 'turn_completed') =>
    daemon.superagent.onMissionNodeSettled({
      missionId: 'demo',
      nodeId: 'dev',
      turn: node.turn,
      reason,
    });
  const routerWrites = () =>
    hc.sentMessages.filter((message) => message.terminal === router.address);
  const tracks = () => daemon.store.db.select().from(superagentTracks).all();
  const prompts = () => daemon.store.db.select().from(superagentPrompts).all();
  return {
    router,
    node,
    hc,
    cli,
    input,
    post,
    send,
    restart,
    settle,
    routerWrites,
    tracks,
    prompts,
  };
}

test('A stays active while B queues, including CLI action, transcript, duplicate receipt and a later reference', async () => {
  const { cli, input, send, router, routerWrites, tracks } = await setup();
  const a = await input('A', '--idempotency-key', 'request-A');
  router.status = { state: 'working' };
  const b = await input('B');
  await send('wrong', [b.entry_id], 2);
  const receipt = await send('do A', [a.entry_id]);
  expect((await send('do A', [a.entry_id])).message_id).toBe(receipt.message_id);
  expect((await input('A', '--idempotency-key', 'request-A')).entry_id).toBe(a.entry_id);
  expect(tracks()).toHaveLength(1);
  expect(tracks()[0].originEntryIds).toEqual([a.entry_id]);
  expect(daemon.superagent.recordToolActionSummary('inspect')?.reply_to_id).toBe(a.entry_id);
  const [answer] = daemon.superagent.ingestRawTranscript('codex', line('assistant', 'A accepted'));
  expect(answer.reply_to_id).toBe(a.entry_id);
  const c = await input('C', '--reply-to', receipt.entry_id);
  router.status = { state: 'idle' };
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  expect(routerWrites()).toHaveLength(2);
  expect(routerWrites()[1].text).toContain(`reply_to_id=${receipt.entry_id}`);
  expect(
    daemon.superagent.queryHistory({ aroundId: c.entry_id }).replyChain.map((entry) => entry.id),
  ).toEqual([a.entry_id, receipt.entry_id, c.entry_id]);
  await send('ambiguous', [], 2);
  await cli(['status', '-m', 'demo', '--origin-entry-id', b.entry_id]);
  expect(daemon.superagent.listEntries().at(-1)?.reply_to_id).toBe(b.entry_id);
  await cli(['send', 'dev', 'untrusted', '-m', 'demo', '--origin-entry-id', b.entry_id], false, 4);
  expect((await send('joint', [b.entry_id, c.entry_id])).origin_entry_ids).toEqual([
    b.entry_id,
    c.entry_id,
  ]);
  await daemon.delivery.flushTarget('demo', 'dev');
  expect(daemon.delivery.listMessages('demo')).toHaveLength(2);
});

test('same Node and turn preserve each track through callback batching, rollback, restart and replies', async () => {
  const { input, send, router, node, tracks, restart, settle, routerWrites } = await setup();
  router.status = { state: 'working' };
  node.status = { state: 'working' };
  const a = await input('A');
  const b = await input('B');
  router.status = { state: 'idle' };
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  const first = await send('one', [a.entry_id]);
  const second = await send('two', [b.entry_id]);
  node.status = { state: 'idle' };
  await daemon.delivery.flushTarget('demo', 'dev');
  expect(node.turn).toBe(1);
  daemon.dbHandle.sqlite.exec(
    "CREATE TRIGGER fail_prompt BEFORE INSERT ON superagent_prompts BEGIN SELECT RAISE(ABORT,'fault'); END",
  );
  expect(() => settle('turn_completed')).toThrow();
  expect(tracks().map((t) => t.status)).toEqual(['watching', 'watching']);
  expect(daemon.superagent.listEntries().filter((e) => e.kind === 'delegation_event')).toHaveLength(
    0,
  );
  daemon.dbHandle.sqlite.exec('DROP TRIGGER fail_prompt');
  expect(settle('turn_completed')).toBe(true);
  expect(settle('turn_completed')).toBe(false);
  await restart();
  const events = daemon.superagent.listEntries().filter((e) => e.kind === 'delegation_event');
  expect(events.map((event) => event.meta.track_id).sort()).toEqual(
    [first.track_id, second.track_id].sort(),
  );
  const callback = routerWrites().at(-1)?.text ?? '';
  expect(callback).toContain('count="2"');
  for (const receipt of [first, second]) expect(callback).toContain(receipt.message_id);
  const text = events.map((event) => `[reply_to=${event.id}] verified ${event.id}`).join('\n');
  const replies = daemon.superagent.ingestRawTranscript(
    'codex',
    [line('user', callback), line('assistant', text)].join('\n'),
  );
  expect(replies.map((reply) => reply.reply_to_id)).toEqual(
    events.map((event) => event.reply_to_id),
  );
  expect(replies.map((reply) => reply.meta.event_ids)).toEqual(events.map((event) => [event.id]));
  expect(settle('turn_completed')).toBe(false);
});

test('a confirmed block survives repeated signals and restart, then the same track delivers its final callback', async () => {
  const { input, send, tracks, restart, settle, routerWrites } = await setup();
  await input('task');
  const receipt = await send('work', []);
  await daemon.delivery.flushTarget('demo', 'dev');
  expect(settle('blocked_confirmed')).toBe(true);
  expect(settle('blocked_confirmed')).toBe(false);
  await restart();
  expect(tracks()[0].status).toBe('watching');
  expect(routerWrites().at(-1)?.text).toContain('blocked_confirmed');
  expect(settle('blocked_confirmed')).toBe(false);
  daemon.superagent.ingestRawTranscript('codex', line('assistant', '[SILENT_ACK]'));
  expect(settle('turn_completed')).toBe(true);
  await restart();
  expect(routerWrites().filter((write) => write.text.includes('blocked_confirmed'))).toHaveLength(
    1,
  );
  expect(routerWrites().filter((write) => write.text.includes('turn_completed'))).toHaveLength(1);
  expect(routerWrites().at(-1)?.text).toContain(receipt.track_id);
  expect(tracks()[0].status).toBe('settled');
});

test('HTTP concurrent dedupe, queue recovery and partial coverage only retry the uncovered input', async () => {
  const { post, router, restart, routerWrites, prompts } = await setup();
  router.status = { state: 'working' };
  const body = { text: 'first', idempotency_key: 'once' };
  const responses = await Promise.all([post(body), post(body)]);
  const receipts = await Promise.all(
    responses.map((r) => r.json() as Promise<{ entry_id: string }>),
  );
  expect(receipts[0].entry_id).toBeTruthy();
  expect(receipts[0].entry_id).toBe(receipts[1].entry_id);
  expect((await post({ ...body, text: 'changed' })).status).toBe(409);
  expect((await post({ text: 'second' })).status).toBe(201);
  expect(routerWrites()).toHaveLength(0);
  router.status = { state: 'idle' };
  await restart();
  expect(routerWrites()).toHaveLength(1);
  const reply = `[reply_to=${receipts[0].entry_id}] done`;
  daemon.superagent.ingestRawTranscript('codex', line('assistant', reply));
  for (let i = 0; i < 3; i++) await daemon.superagent.onRuntimeTransition('working', 'idle');
  expect(routerWrites()).toHaveLength(3);
  expect(routerWrites()[1].text).not.toContain('first');
  expect(routerWrites()[1].text).toContain('second');
  expect(prompts().map((p) => p.status)).toEqual(['processed', 'failed']);
  expect(daemon.superagent.listEntries().at(-1)?.content).toContain('重试上限');
});

test('lost Router receipt is visible and never retried, matching transcript recovers the association', async () => {
  const { post, hc, restart, routerWrites, prompts } = await setup();
  const original = hc.terminalSend.bind(hc);
  hc.terminalSend = async (params) => {
    await original(params);
    throw new Error('connection lost');
  };
  const body = { text: 'work', idempotency_key: 'request' };
  const receipt = (await (await post(body)).json()) as { entry_id: string; prompt_status: string };
  expect(receipt.prompt_status).toBe('unconfirmed');
  expect(daemon.superagent.listEntries().at(-1)?.content).toContain('待核实');
  await restart();
  await post(body);
  expect(routerWrites()).toHaveLength(1);
  const raw = [line('user', routerWrites()[0].text), line('assistant', 'answer')].join('\n');
  expect(daemon.superagent.ingestRawTranscript('codex', raw)[0].reply_to_id).toBe(receipt.entry_id);
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  expect(prompts()[0].status).toBe('processed');
  expect(routerWrites()).toHaveLength(1);
});

test('lost Node receipt stays unconfirmed across sweeps and restart until matching Session history', async () => {
  const { input, send, hc, node, restart, settle } = await setup();
  const a = await input('request');
  const original = hc.terminalSend.bind(hc);
  hc.terminalSend = async (params) => {
    await original(params);
    throw new Error('lost acknowledgement');
  };
  const action = await send('execute', [a.entry_id]);
  await daemon.delivery.sweepAllPending();
  expect(daemon.delivery.listMessages('demo')[0].status).toBe('unconfirmed');
  expect(settle('turn_completed')).toBe(false);
  await restart();
  expect((await send('execute', [a.entry_id])).message_id).toBe(action.message_id);
  await daemon.delivery.sweepAllPending();
  const writes = hc.sentMessages.filter((m) => m.terminal === node.address);
  expect(writes).toHaveLength(1);
  const history = (sessionId: string) =>
    daemon.superagent.reconcileNodeHistory('demo', 'dev', () => ({
      sessionId,
      turns: [{ role: 'user', text: writes[0].text }],
    }));
  history('different');
  expect(settle('turn_completed')).toBe(false);
  history('worker-session');
  expect(settle('turn_completed')).toBe(true);
});

test('restart reconciles committed receipts and quarantines both interrupted writes without replay', async () => {
  const { router, node, restart, input, send, routerWrites, prompts, hc } = await setup();
  const a = await input('A');
  node.status = { state: 'working' };
  const delivered = await send('one', [a.entry_id]);
  const uncertain = await send('two', [a.entry_id]);
  await daemon.delivery.flushTarget('demo', 'dev');
  const sql = daemon.dbHandle.sqlite;
  sql
    .query("UPDATE messages SET status = 'delivered', target_turn = 8 WHERE id = ?")
    .run(delivered.message_id);
  sql.query("UPDATE messages SET status = 'delivering' WHERE id = ?").run(uncertain.message_id);
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  await input('B');
  sql.exec("UPDATE superagent_prompts SET status = 'sending' WHERE status = 'active'");
  await restart();
  node.status = { state: 'idle' };
  await daemon.delivery.sweepAllPending();
  const cards = daemon.superagent.listEntries().filter((entry) => entry.kind === 'delivery_track');
  expect(cards[0].meta).toMatchObject({ status: 'delivered', target_turn: 8 });
  expect(cards[1].meta.status).toBe('unconfirmed');
  expect(prompts().at(-1)?.status).toBe('unconfirmed');
  expect(routerWrites()).toHaveLength(2);
  expect(hc.sentMessages.every((message) => message.terminal === router.address)).toBe(true);
});

test('late transcript uses original batch and an intervening reference is rechecked at callback delivery', async () => {
  const { input, send, router, restart, settle, routerWrites } = await setup();
  const a = await input('A');
  const action = await send('dispatch A', [a.entry_id]);
  await daemon.delivery.flushTarget('demo', 'dev');
  router.status = { state: 'working' };
  expect(settle('turn_completed')).toBe(true);
  const b = await input('B');
  const c = await input('C', '--reply-to', action.entry_id);
  router.status = { state: 'idle' };
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  const raw = [
    line('user', routerWrites()[0].text),
    line('assistant', 'old output'),
    line('user', routerWrites()[1].text),
    line('assistant', '[reply_to=' + b.entry_id + ',' + c.entry_id + '] acknowledged'),
  ].join('\n');
  const replies = daemon.superagent.ingestRawTranscript('codex', raw);
  expect(replies[0].reply_to_id).toBe(a.entry_id);
  expect(replies[1].meta.origin_entry_ids).toEqual([b.entry_id, c.entry_id]);
  await restart();
  const callback = routerWrites().at(-1)?.text;
  expect(callback).toContain('related_entry_ids=' + c.entry_id);
  expect(callback).not.toContain(b.entry_id);
});

test('started=false is uncertain and a rejected receipt key cannot create another action', async () => {
  const { hc, cli, input, post, tracks, routerWrites } = await setup();
  const a = await input('A');
  const flags = ['-m', 'demo', '--origin-entry-id', a.entry_id, '--idempotency-key', 'action-1'];
  await cli(['send', 'dev', 'one', ...flags]);
  await cli(['send', 'dev', 'changed', ...flags], true, 5);
  expect(tracks()).toHaveLength(1);
  await daemon.delivery.flushTarget('demo', 'dev');
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  const original = hc.terminalSend.bind(hc);
  hc.terminalSend = async (params) => ({ ...(await original(params)), started: false });
  const body = { text: 'B', idempotency_key: 'request-B' };
  expect(await (await post(body)).json()).toMatchObject({ prompt_status: 'unconfirmed' });
  await daemon.superagent.onRuntimeTransition('working', 'idle');
  expect(await (await post(body)).json()).toMatchObject({ prompt_status: 'unconfirmed' });
  expect(routerWrites()).toHaveLength(2);
});

test('a second input is durably acknowledged while the first Router send is still in flight', async () => {
  const { hc, post, prompts, routerWrites } = await setup();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = hc.terminalSend.bind(hc);
  hc.terminalSend = async (params) => {
    started.resolve();
    await release.promise;
    return original(params);
  };
  const first = post({ text: 'A' });
  await started.promise;
  try {
    const second = await post({ text: 'B' });
    expect(await second.json()).toMatchObject({ prompt_status: 'queued' });
    expect(prompts().map((item) => item.status)).toEqual(['sending', 'queued']);
  } finally {
    release.resolve();
  }
  expect((await first).status).toBe(201);
  expect(routerWrites()).toHaveLength(1);
  expect(routerWrites()[0].text).toEndWith('A');
});
