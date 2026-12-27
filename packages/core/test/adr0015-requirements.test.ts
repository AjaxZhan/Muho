import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { eq } from 'drizzle-orm';
import { runCli } from '../../cli/src/runner.ts';
import { kanbanCards, superagentEntries } from '../src/db/schema.ts';
import { MuhoDaemon } from '../src/index.ts';
import { buildThinClientScript } from '../src/tunnel/thin-client.ts';
import { authorize, liveAgent } from './requirement-fixture.ts';

const missionId = 'test-review';
const id = 'KB-01';
let home: string;
let daemon: MuhoDaemon;
afterEach(async () => {
  await daemon.stop();
  rmSync(home, { recursive: true, force: true });
});

async function fixture(enabled = true) {
  home = mkdtempSync(join(tmpdir(), 'muho-review-'));
  const hc = new MockHcClient();
  daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
  const info = await daemon.start(0);
  daemon.store.createMission(
    MissionFileSchema.parse({
      version: 1,
      mission: { id: missionId, name: 'Review', background: '' },
      nodes: [],
      scheduler: { enabled },
      recovery: { auto_resume: true },
    }),
  );
  const dispatcher = await liveAgent(daemon, hc, missionId, 'dispatcher', 'dispatcher');
  const worker = await liveAgent(daemon, hc, missionId, 'worker', 'normal', 'idle');
  const reviewer = await liveAgent(daemon, hc, missionId, 'auditor');
  await liveAgent(daemon, hc, missionId, 'author', 'normal', 'idle');
  const nodeToken = (node: string) => daemon.auth.issueNodeToken(missionId, node);
  const post = async (actor: string, path: string, body: unknown) => {
    const token = actor === 'user' ? info.token : nodeToken(actor);
    return fetch(`${info.url}/api/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  };
  const operator = `ui/missions/${missionId}/kanban/cards/${id}/requirements`;
  const state = () => daemon.kanban.requirements.get(missionId, id);
  const ready = () => daemon.scheduler.getStatus(missionId).readyTodoCards.map((card) => card.id);
  const dispatch = (revision = state().revision) =>
    post('dispatcher', 'agent/kanban/dispatch', { id, revision, to: 'worker' });
  const create = () =>
    daemon.kanban.upsertCard(missionId, {
      id,
      status: 'todo',
      title: 'Reproduce layout drift',
      actorNode: 'author',
    });
  const source = () => {
    daemon.store.db
      .insert(superagentEntries)
      .values({
        id: 'input',
        role: 'user',
        content: 'Fix layout',
        createdAt: Date.now(),
        focusMissionId: missionId,
      })
      .run();
    return {
      missionId,
      cardId: id,
      targetNode: 'worker',
      entryId: 'input',
      revision: state().revision,
    };
  };
  return {
    info,
    hc,
    dispatcher,
    worker,
    reviewer,
    nodeToken,
    post,
    operator,
    state,
    ready,
    dispatch,
    create,
    source,
  };
}

test('managed identity, independent review, one clarification, exact operator authorization, and thin CLI dispatch', async () => {
  const { info, hc, nodeToken, post, operator, state, ready, reviewer } = await fixture();
  const draft = await post('author', 'agent/kanban/upsert', {
    id,
    title: 'Draft',
    priority: 'P0',
    fields: { approved: true },
  });
  expect(draft.status).toBe(200);
  expect(daemon.kanban.getCard(missionId, id)?.status).toBe('backlog');
  await post('author', 'agent/kanban/upsert', {
    id,
    status: 'todo',
    assignee_node: 'worker',
    authorizedBy: 'user:web',
  });
  const { revision } = state();
  const request = { action: 'request', reviewer: 'auditor', revision };
  for (const actor of ['author', 'auditor', 'dispatcher'])
    expect((await post(actor, operator, request)).status).toBe(403);
  for (const actor of ['author', 'worker', 'dispatcher', 'missing']) {
    expect((await post('user', operator, { ...request, reviewer: actor })).status).toBe(403);
  }
  expect((await post('user', operator, request)).status).toBe(200);
  reviewer.status = { state: 'idle' };
  await daemon.delivery.flushTarget(missionId, 'auditor');
  expect(hc.sentMessages.at(-1)?.text).toContain('muho kanban review KB-01');
  const question = {
    id,
    revision,
    request: state().request,
    verdict: 'needs_human',
    evidence: 'Conflicting input sizes',
    question: 'How many nodes?',
  };
  expect((await post('author', 'agent/kanban/review', question)).status).toBe(403);
  expect((await post('auditor', 'agent/kanban/review', question)).status).toBe(200);
  expect((await post('auditor', 'agent/kanban/review', question)).status).toBe(403);
  expect(daemon.subs.listInbox(missionId)).toHaveLength(1);
  expect(ready()).toEqual([]);
  const inboxPath = `ui/missions/${missionId}/inbox/${state().inboxId}/resolve`;
  expect((await post('user', inboxPath, { reply: '50 nodes' })).status).toBe(200);
  await post('user', inboxPath, { reply: '999 nodes' });
  expect(state().answer).toBe('50 nodes');
  expect(state().request).not.toBe(question.request);
  const thin = async (node: string, args: string[]) => {
    const process = Bun.spawn(['sh', '-s', '--', 'kanban', ...args], {
      stdin: new Blob([buildThinClientScript()]),
      env: { MUHO_NODE_TOKEN: nodeToken(node), MUHO_HUB_URL: info.url },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(await process.exited).toBe(0);
  };
  await thin('auditor', [
    'review',
    id,
    '--revision',
    revision,
    '--request',
    state().request ?? '',
    '--verdict',
    'approved',
    '--evidence',
    'Reproduced',
    '--scope',
    '50 nodes',
    '--acceptance',
    'Stable coordinates',
  ]);
  expect(ready()).toEqual([]);
  expect(
    (await post('user', operator, { action: 'authorize', revision, request: question.request }))
      .status,
  ).toBe(409);
  expect(
    (await post('user', operator, { action: 'authorize', revision, request: state().request }))
      .status,
  ).toBe(200);
  expect(ready()).toEqual([id]);
  await thin('dispatcher', ['dispatch', id, '--revision', revision, '--to', 'worker']);
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(hc.sentMessages.filter((m) => m.text.includes('[Kanban KB-01]'))).toHaveLength(1);
  expect(hc.sentMessages.at(-1)?.text).toContain('Stable coordinates');
  expect(ready()).toEqual([]);
});

test('legacy, unreviewed and edited cards cannot wake, delegate, hand over, rework or resume', async () => {
  const { hc, post, ready, state, dispatch, create } = await fixture();
  await create();
  daemon.store.db
    .update(kanbanCards)
    .set({ requirementJson: null })
    .where(eq(kanbanCards.id, id))
    .run();
  expect(ready()).toEqual([]);
  expect((await dispatch()).status).toBe(409);
  expect(
    (
      await post('dispatcher', 'agent/send', {
        to: 'worker',
        kind: 'report',
        urgent: true,
        content: 'start',
      })
    ).status,
  ).toBe(403);
  for (const role of ['normal', 'review']) {
    expect(
      (
        await post('dispatcher', 'agent/delegate', {
          node_id: 'child',
          role: 'unapproved',
          task: 'start',
          node_role: role,
          machine: 'local',
          workspace: home,
        })
      ).status,
    ).toBe(403);
    expect(daemon.store.getNodeRow(missionId, 'child')).toBeUndefined();
  }
  const revision = authorize(daemon, missionId, id);
  await daemon.kanban.upsertCard(missionId, { id, priority: 'P0', artifacts: ['test.log'] });
  expect(state().revision).toBe(revision);
  expect(ready()).toEqual([id]);
  const path = join(daemon.store.missionSharedDir(missionId), 'kanban/cards', `${id}.yaml`);
  const raw = readFileSync(path, 'utf8');
  writeFileSync(path, `${raw}approved: true\n`);
  expect(ready()).toEqual([]);
  daemon.kanban.syncFromDisk(missionId);
  expect(state().revision).not.toBe(revision);
  writeFileSync(path, raw);
  daemon.kanban.syncFromDisk(missionId);
  expect(ready()).toEqual([]);
  expect((await dispatch(revision)).status).toBe(409);
  await daemon.kanban.upsertCard(missionId, { id: 'KB-00', status: 'done' });
  await daemon.kanban.upsertCard(missionId, { id, depends_on: ['KB-00'] });
  expect(daemon.kanban.findReusableDownstreamCards(missionId, 'KB-00')).toEqual([]);
  await daemon.kanban.upsertCard(missionId, { id, status: 'running', assignee_node: 'worker' });
  await expect(
    daemon.scheduler.handleAcceptanceRejected({ missionId, cardId: id, feedback: 'retry' }),
  ).rejects.toThrow();
  daemon.store.patchNodeRuntime(missionId, 'worker', { interruptReason: 'network_or_sleep' });
  expect(daemon.recovery.triggerRecovery(missionId, 'network.restored').resumedNodes).toEqual([]);
  expect(hc.sentMessages).toHaveLength(0);
});

for (const change of [
  'scope',
  'session',
  'pause',
  'dependency',
  'withdraw',
  'reviewer',
  'quota',
] as const) {
  test(`queued dispatch revalidates ${change} before PTY delivery`, async () => {
    const { worker, hc, dispatch, post, operator, create } = await fixture();
    await create();
    await daemon.kanban.upsertCard(missionId, { id: 'KB-00', status: 'done' });
    await daemon.kanban.upsertCard(missionId, { id, depends_on: ['KB-00'] });
    const revision = authorize(daemon, missionId, id);
    worker.status = { state: 'working' };
    const results = await Promise.all([dispatch(), dispatch()]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    if (change === 'scope')
      await daemon.kanban.upsertCard(missionId, { id, acceptance_criteria: 'changed' });
    if (change === 'session')
      daemon.store.patchNodeRuntime(missionId, 'worker', { sessionId: 'new' });
    if (change === 'pause') {
      daemon.store.updateMissionMeta(missionId, { scheduler: { enabled: false } });
      daemon.scheduler.pause(missionId);
      daemon.store.updateMissionMeta(missionId, { scheduler: { enabled: true } });
    }
    if (change === 'dependency')
      await daemon.kanban.upsertCard(missionId, { id: 'KB-00', status: 'backlog' });
    if (change === 'withdraw')
      expect((await post('user', operator, { revision, action: 'withdraw' })).status).toBe(200);
    if (change === 'reviewer')
      daemon.store.patchNodeRuntime(missionId, 'auditor', { sessionId: 'new' });
    if (change === 'quota') {
      daemon.store.updateMissionMeta(missionId, {
        scheduler: { enabled: true, max_concurrent_nodes: 1 },
      });
      daemon.store.patchNodeRuntime(missionId, 'author', { hcStatus: 'working' });
    }
    worker.status = { state: 'idle' };
    await daemon.delivery.flushTarget(missionId, 'worker');
    expect(hc.sentMessages).toHaveLength(0);
    expect(daemon.delivery.listMessages(missionId).find((m) => m.toNode === 'worker')?.status).toBe(
      'cancelled',
    );
  });
}

test('an invalidated claim updates the Bot receipt only after the edit commits', async () => {
  const { source, create, worker, state } = await fixture(false);
  await create();
  worker.status = { state: 'working' };
  const claim = daemon.scheduler.claimDirect(source());
  const receipt = daemon.scheduler.deliverClaim(missionId, id, claim.id, 'Fix layout');
  daemon.superagent.appendEntry({
    id: 'tracked-card',
    role: 'action',
    kind: 'delivery_track',
    linkedMessageId: receipt.message_id,
    content: 'Fix layout',
    meta: { status: 'queued' },
  });
  const status = () =>
    daemon.superagent.listEntries().find((item) => item.id === 'tracked-card')?.meta.status;
  expect(() => daemon.store.db.transaction(() => {
    daemon.kanban.requirements.cancelPending(state().claim!);
    throw new Error('rejected edit');
  })).toThrow('rejected edit');
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(status()).toBe('queued');
  await daemon.kanban.upsertCard(missionId, { id, acceptance_criteria: 'new scope' });
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(status()).toBe('cancelled');
});

test('direct user delegation verifies source with scheduling off and persists a single claim across restart', async () => {
  const { hc, source, create, state } = await fixture(false);
  await create();
  const input = source();
  expect(() => daemon.scheduler.claimDirect({ ...input, entryId: 'unknown' })).toThrow();
  const claim = daemon.scheduler.claimDirect(input);
  const receipt = daemon.scheduler.deliverClaim(missionId, id, claim.id, 'Fix layout');
  await daemon.delivery.flushTarget(missionId, 'worker');
  await daemon.stop();
  daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
  expect(state().claim?.id).toBe(claim.id);
  expect(daemon.scheduler.claimDirect(input).id).toBe(claim.id);
  expect(daemon.scheduler.deliverClaim(missionId, id, claim.id, 'Fix layout').message_id).toBe(
    receipt.message_id,
  );
  expect(hc.sentMessages).toHaveLength(1);
});

test('Router and Dispatcher compete for the same round and a stale rework is cancelled', async () => {
  const { worker, hc, source, create, state } = await fixture();
  await create();
  const revision = authorize(daemon, missionId, id);
  const input = source();
  const outcomes = await Promise.allSettled([
    Promise.resolve().then(() => daemon.scheduler.dispatch.claim(input, 'dispatcher')),
    Promise.resolve().then(() => daemon.scheduler.claimDirect(input)),
  ]);
  expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const claim = state().claim;
  if (!claim) throw new Error('Missing winning claim');
  expect(claim.revision).toBe(revision);
  daemon.scheduler.deliverClaim(missionId, id, claim.id);
  await daemon.delivery.flushTarget(missionId, 'worker');
  await daemon.kanban.upsertCard(missionId, { id, status: 'review', assignee_node: 'worker' });
  worker.status = { state: 'working' };
  await daemon.scheduler.handleAcceptanceRejected({
    missionId,
    cardId: id,
    feedback: 'fix regression',
  });
  await daemon.kanban.upsertCard(missionId, { id, fields: { summary: 'new constraints' } });
  worker.status = { state: 'idle' };
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(hc.sentMessages).toHaveLength(1);
  expect(hc.sentMessages[0]?.text).not.toContain('fix regression');
});

test('request and approval history survives invalidation and delayed replies cannot approve another revision', async () => {
  const { create, post, operator, state, ready } = await fixture();
  await create();
  const revision = state().revision;
  await post('user', operator, { action: 'request', revision, reviewer: 'auditor' });
  const question = {
    id,
    revision,
    request: state().request,
    evidence: 'No performance baseline',
    verdict: 'needs_human',
    question: 'Which baseline?',
  };
  await post('auditor', 'agent/kanban/review', question);
  const inboxId = state().inboxId;
  await daemon.kanban.upsertCard(missionId, {
    id,
    t_workspace: '/new-target',
    actorNode: 'author',
  });
  await post('user', `ui/missions/${missionId}/inbox/${inboxId}/resolve`, {
    reply: 'Old decision',
  });
  expect(state().history.some((entry) => entry.action === 'reviewed')).toBe(true);
  expect(state().answer).toBeUndefined();
  expect(daemon.subs.listInbox(missionId)).toHaveLength(0);
  expect((await post('auditor', 'agent/kanban/review', question)).status).toBe(409);
  expect(ready()).toEqual([]);
});

test('failed rework rolls back card and claim, reassignment needs explicit verification and new approval', async () => {
  const { post, operator, create, state, dispatch, ready } = await fixture();
  await create();
  const revision = authorize(daemon, missionId, id);
  await dispatch();
  await daemon.delivery.flushTarget(missionId, 'worker');
  const card = await daemon.kanban.upsertCard(missionId, {
    id,
    status: 'review',
    assignee_node: 'worker',
  });
  const claimId = state().claim?.id;
  const reject = `ui/missions/${missionId}/kanban/cards/${id}/reject`;
  expect(
    (await post('user', reject, { revision, claimId: 'stale', feedback: 'retry' })).status,
  ).toBe(409);
  daemon.store.updateMissionMeta(missionId, {
    scheduler: { enabled: true, max_concurrent_nodes: 1 },
  });
  daemon.store.patchNodeRuntime(missionId, 'author', { hcStatus: 'working' });
  expect((await post('user', reject, { revision, claimId, feedback: 'retry' })).status).toBe(409);
  expect(daemon.kanban.getCard(missionId, id)).toEqual(card);
  expect(state().claim?.id).toBe(claimId);
  await daemon.kanban.upsertCard(missionId, { id, status: 'todo', assignee_node: 'author' });
  const changed = state().revision;
  expect(changed).not.toBe(revision);
  expect(state().claim?.id).toBe(claimId);
  expect(
    (await post('user', operator, { action: 'request', revision: changed, reviewer: 'auditor' }))
      .status,
  ).toBe(409);
  expect(
    (
      await post('user', operator, {
        action: 'release',
        revision: changed,
        claimId,
        verification: 'Checked diff; worker stopped',
      })
    ).status,
  ).toBe(200);
  expect(state().claim).toBeUndefined();
  expect(ready()).toEqual([]);
});

test('a stale queued wake cannot ride along with another approved todo', async () => {
  const { hc, dispatcher, create, ready } = await fixture();
  await create();
  authorize(daemon, missionId, id);
  await daemon.kanban.upsertCard(missionId, { id: 'KB-02', title: 'Second', status: 'todo' });
  authorize(daemon, missionId, 'KB-02');
  expect(daemon.scheduler.evaluateAndWakeDispatcher(missionId, 'test').woke).toBe(true);
  await daemon.kanban.upsertCard(missionId, { id, title: 'Different scope' });
  expect(ready()).toEqual(['KB-02']);
  dispatcher.status = { state: 'idle' };
  await daemon.delivery.flushTarget(missionId, 'dispatcher');
  expect(hc.sentMessages).toHaveLength(0);
});

test('only a delivered and still authorized running claim may resume', async () => {
  const { hc, worker, create, dispatch } = await fixture();
  await create();
  authorize(daemon, missionId, id);
  await dispatch();
  await daemon.delivery.flushTarget(missionId, 'worker');
  await daemon.kanban.upsertCard(missionId, { id, status: 'running', assignee_node: 'worker' });
  daemon.store.patchNodeRuntime(missionId, 'worker', {
    interruptReason: 'network_or_sleep',
    hcStatus: 'error',
  });
  worker.status = { state: 'error', msg: 'network' };
  expect(daemon.recovery.triggerRecovery(missionId, 'network.restored').resumedNodes).toEqual([
    'worker',
  ]);
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(hc.sentMessages.at(-1)?.text).toContain('[Auto-Resume');
  worker.status = { state: 'working' };
  daemon.recovery.triggerRecovery(missionId, 'system.wake');
  await daemon.kanban.upsertCard(missionId, { id, title: 'Scope changed' });
  worker.status = { state: 'idle' };
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(hc.sentMessages.filter((m) => m.text.includes('[Auto-Resume'))).toHaveLength(1);
});

test('only the recipient can read an active delegation and stale reads have no side effects', async () => {
  const { info, nodeToken, post, worker, create, source, state } = await fixture(false);
  await create();
  worker.status = { state: 'working' };
  const claim = daemon.scheduler.claimDirect(source());
  const content = '复查第 24 页\n'.repeat(300) + '保留原始 📝';
  const { message_id: delivery } = daemon.scheduler.deliverClaim(missionId, id, claim.id, content);
  const read = (node: string) => post(node, 'agent/context', { delivery });
  expect((await read('worker')).status).toBe(404);
  worker.status = { state: 'idle' };
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect((await read('author')).status).toBe(404);
  const env = { MUHO_NODE_TOKEN: nodeToken('worker'), MUHO_HUB_URL: info.url };
  let out = '';
  const code = await runCli(['context', '--delivery', delivery], {
    env, cwd: home, isTty: false, readStdin: async () => '',
    stdout: (s) => { out += s; }, stderr: (s) => { throw new Error(s); },
  });
  expect(code).toBe(0);
  expect(JSON.parse(out).delivery).toMatchObject({ id: delivery, body: content });
  const thin = Bun.spawn(['sh', '-s', '--', 'context', '--delivery', delivery], {
    stdin: new Blob([buildThinClientScript()]), env, stdout: 'pipe',
  });
  expect((await new Response(thin.stdout).json()).delivery.body).toBe(content);
  expect(await thin.exited).toBe(0);
  daemon.store.patchNodeRuntime(missionId, 'worker', { sessionId: 'replacement' });
  const before = state();
  expect((await read('worker')).status).toBe(404);
  expect(state()).toEqual(before);
});

test('unknown PTY outcome is recorded for verification without another send', async () => {
  const { hc, dispatch, create, state } = await fixture();
  await create();
  authorize(daemon, missionId, id);
  let attempts = 0;
  hc.terminalSend = async () => {
    attempts++;
    throw new Error('response lost');
  };
  expect((await dispatch()).status).toBe(202);
  await daemon.delivery.flushTarget(missionId, 'worker');
  await daemon.delivery.flushTarget(missionId, 'worker');
  expect(attempts).toBe(1);
  const claim = state().claim;
  if (!claim) throw new Error('Expected claim retained for verification');
  expect(daemon.kanban.requirements.messageStatus(claim)).toBe('unconfirmed');
  expect((await dispatch()).status).toBe(409);
});

test('direct claim before spawn pins the requested machine and workspace', async () => {
  const { hc, source, create } = await fixture(false);
  await create();
  const spawn = { machine: 'local', workspace: daemon.store.missionRoot(missionId) };
  const claim = daemon.scheduler.claimDirect({ ...source(), targetNode: 'new-node', spawn });
  expect(() => daemon.scheduler.deliverClaim(missionId, id, claim.id, 'Fix layout')).toThrow();
  await liveAgent(daemon, hc, missionId, 'new-node', 'normal', 'idle');
  daemon.scheduler.deliverClaim(missionId, id, claim.id, 'Fix layout');
  await daemon.delivery.flushTarget(missionId, 'new-node');
  expect(hc.sentMessages).toHaveLength(1);
});
