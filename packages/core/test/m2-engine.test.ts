import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import type { MissionFile, NodeConfig } from '@muho/shared';
import {
  buildThinClientScript,
  CodexAdapter,
  DeliveryEngine,
  ensureNodeWorktree,
  evaluatePreToolUseCommand,
  KanbanConflictError,
  KanbanService,
  MissionStore,
  mergeGatedCodexHooks,
  openMuhoDatabase,
  pushThinClientIfChanged,
  RateLimitedError,
  redactSecrets,
  SessionMirrorService,
  SharedSpaceError,
  SharedSpaceService,
  SubscriptionAndInboxService,
  TunnelManager,
  TurnDiffService,
} from '../src/index.ts';

function createTestEnv(platform: NodeJS.Platform = 'darwin') {
  const tempDir = mkdtempSync(join(tmpdir(), 'muho-m2-'));
  const dbHandle = openMuhoDatabase(join(tempDir, 'muho.db'));
  const store = new MissionStore({ muhoHome: tempDir, db: dbHandle.db });
  const shared = new SharedSpaceService(store);
  const kanban = new KanbanService(store);
  const hc = new MockHcClient();
  const delivery = new DeliveryEngine({ store, sharedSpace: shared, hc, platform });
  const subs = new SubscriptionAndInboxService({ store, delivery, hc });
  const mirror = new SessionMirrorService({ store, hc });

  const sampleMission: MissionFile = {
    version: 1,
    mission: {
      id: 'icse27',
      name: 'ICSE 2027 Rebuttal',
      template: 'general',
      background: 'Respond to R1/R2/R3 reviews.',
    },
    nodes: [
      {
        id: 'writer',
        description: 'Paper writer',
        parent: null,
        hc: { machine: 'local', space: 'icse27', tag: 'writing', address: 't1' },
        workspace: { path: '/papers/icse27', isolation: 'none' },
        agent: { client: 'codex', session_id: null, role: 'writer' },
      },
      {
        id: 'exp_manager',
        description: 'Experiment lead',
        parent: null,
        hc: { machine: 'local', space: 'icse27', tag: 'exp', address: 't2' },
        workspace: { path: '/code/icse27', isolation: 'none' },
        agent: { client: 'codex', session_id: null, role: 'exp-lead' },
      },
      {
        id: 'exp_r2',
        description: 'R2 ablation worker',
        parent: 'exp_manager',
        hc: { machine: 'gpu1', space: 'icse27', tag: 'r2', address: 'gpu1/t3' },
        workspace: { path: '/data/icse27', isolation: 'git-worktree' },
        agent: { client: 'codex', session_id: null, role: 'ablation' },
      },
    ],
    shared: { dir: 'shared' },
  };

  return {
    tempDir,
    dbHandle,
    store,
    shared,
    kanban,
    hc,
    delivery,
    subs,
    mirror,
    sampleMission,
    cleanup() {
      delivery.stop();
      dbHandle.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

describe('@muho/core M2 engine', () => {
  test('SQLite WAL, MissionStore AST comment preservation, and redacted dual-write events.jsonl', () => {
    const env = createTestEnv();
    try {
      const modeRow = env.dbHandle.sqlite.query('PRAGMA journal_mode').get() as {
        journal_mode: string;
      };
      expect(modeRow.journal_mode.toLowerCase()).toBe('wal');

      const rawYaml = `# User top comment\nversion: 1\nmission:\n  id: icse27\n  name: ICSE 2027\n  background: Test\nnodes:\n  # Keep writer comment\n  - id: writer\n    parent: null\n    hc: { machine: local, space: icse27, tag: writing, address: null }\n    workspace: { path: /papers, isolation: none }\n    agent: { client: codex, session_id: null, role: writer }\n`;
      env.store.createMission(env.sampleMission, { rawYaml });

      env.store.patchNodeRuntime('icse27', 'writer', { address: 't42', sessionId: 'sess-abc' });
      const newChild: NodeConfig = {
        id: 'reviewer',
        description: 'Review helper',
        parent: 'writer',
        hc: { machine: 'local', space: 'icse27', tag: 'rev', address: null },
        workspace: { path: '/papers', isolation: 'none' },
        agent: null,
      };
      env.store.addNodeToMission('icse27', newChild);

      const savedYaml = readFileSync(env.store.missionYamlPath('icse27'), 'utf8');
      expect(savedYaml).toContain('# User top comment');
      expect(savedYaml).toContain('# Keep writer comment');
      expect(savedYaml).toContain('t42');
      expect(savedYaml).toContain('sess-abc');
      expect(savedYaml).toContain('reviewer');

      env.store.appendEvent({
        missionId: 'icse27',
        actorNode: 'writer',
        kind: 'test.audit',
        payload: { auth: 'Bearer super-secret-token-12345', key: 'sk-1234567890abcdef123456' },
      });

      const jsonl = readFileSync(env.store.missionEventsJsonlPath('icse27'), 'utf8');
      expect(jsonl).not.toContain('super-secret-token-12345');
      expect(jsonl).not.toContain('sk-1234567890abcdef123456');
      expect(jsonl).toContain('[REDACTED]');
      expect(redactSecrets('MUHO_NODE_TOKEN=abc123456')).toBe('MUHO_NODE_TOKEN=[REDACTED]');
      expect(redactSecrets('MUHO_NODE_TOKEN="quoted-secret-999"')).toBe(
        'MUHO_NODE_TOKEN=[REDACTED]',
      );
    } finally {
      env.cleanup();
    }
  });

  test('SharedSpaceService enforces realpath sandbox and optimistic sha256/create_only writes', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);

      const w1 = env.shared.write('icse27', 'notes/r2.md', 'line1\nline2\nline3', {
        mode: 'create_only',
        actorNode: 'exp_r2',
      });
      expect(w1.path).toBe('notes/r2.md');

      expect(() =>
        env.shared.write('icse27', 'notes/r2.md', 'dup', { mode: 'create_only' }),
      ).toThrow(SharedSpaceError);

      expect(() =>
        env.shared.write('icse27', 'notes/r2.md', 'stale', { sha256: 'deadbeef' }),
      ).toThrow(/SHA-256 mismatch/);

      const w2 = env.shared.write('icse27', 'notes/r2.md', '\nline4', {
        mode: 'append',
        sha256: w1.sha256,
      });
      expect(w2.sha256).not.toBe(w1.sha256);

      const read = env.shared.read('icse27', 'notes/r2.md', { offset: 2, limit: 2 });
      expect(read.text).toBe('line2\nline3');
      expect(read.lines).toBe(4);

      // Traversal escape must fail
      expect(() => env.shared.read('icse27', '../mission.yaml')).toThrow(
        /escapes shared\/ sandbox/,
      );

      // Symlink escape must fail
      const outsideFile = join(env.tempDir, 'secret.txt');
      writeFileSync(outsideFile, 'top-secret');
      symlinkSync(outsideFile, join(env.store.missionSharedDir('icse27'), 'escape-link.txt'));
      expect(() => env.shared.read('icse27', 'escape-link.txt')).toThrow(
        /escapes shared\/ sandbox/,
      );

      // Stage to remote machine via hc file.write
      const staged = await env.shared.stage({
        missionId: 'icse27',
        relPath: 'notes/r2.md',
        hc: env.hc,
        machine: 'gpu1',
        destPath: '/tmp/staged-r2.md',
        actorNode: 'exp_r2',
      });
      expect(staged.bytes).toBeGreaterThan(0);
      const remoteCopy = await env.hc.fileRead({ on: 'gpu1', path: '/tmp/staged-r2.md' });
      expect(remoteCopy.text).toContain('line4');
    } finally {
      env.cleanup();
    }
  });

  test('KanbanService manages 1-Card-1-File, optimistic version locks, dynamic schema fields, and external YAML reload', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);

      const c1 = await env.kanban.upsertCard('icse27', {
        title: 'Run R2 ablation',
        priority: 'P0',
        assignee_node: 'exp_r2',
        actorNode: 'exp_manager',
      });
      expect(c1.id).toBe('KB-01');
      expect(c1.version).toBe(1);
      expect(
        existsSync(join(env.store.missionSharedDir('icse27'), 'kanban', 'cards', 'KB-01.yaml')),
      ).toBe(true);

      // Stale expectedVersion triggers KanbanConflictError
      await expect(
        env.kanban.upsertCard('icse27', {
          id: 'KB-01',
          status: 'done',
          expectedVersion: 99,
        }),
      ).rejects.toBeInstanceOf(KanbanConflictError);

      // Valid optimistic update increments version
      const c1v2 = await env.kanban.upsertCard('icse27', {
        id: 'KB-01',
        status: 'running',
        artifacts: ['shared/r2.md'],
        expectedVersion: 1,
      });
      expect(c1v2.version).toBe(2);
      expect(c1v2.artifacts).toEqual(['shared/r2.md']);

      // Dynamic schema extension applies default value to existing cards without migration
      env.kanban.addField('icse27', {
        name: 'reviewer',
        type: 'enum',
        values: ['R1', 'R2', 'R3'],
        default: 'R2',
      });
      const listed = env.kanban.listCards('icse27');
      expect(listed[0].fields.reviewer).toBe('R2');

      // External manual YAML edit on disk is picked up by syncFromDisk (while self-writes are skipped)
      expect(env.kanban.syncFromDisk('icse27').synced).toEqual([]);
      const cardFile = join(env.store.missionSharedDir('icse27'), 'kanban', 'cards', 'KB-01.yaml');
      const edited = readFileSync(cardFile, 'utf8').replace('status: running', 'status: review');
      writeFileSync(cardFile, edited, 'utf8');
      expect(env.kanban.syncFromDisk('icse27').synced).toEqual(['KB-01']);
      expect(env.kanban.getCard('icse27', 'KB-01')?.status).toBe('review');
      expect(env.kanban.getCard('icse27', 'KB-01')?.fields.reviewer).toBe('R2');

      // Concurrent auto-ID creation MUST allocate distinct IDs without overwriting
      const [autoA, autoB] = await Promise.all([
        env.kanban.upsertCard('icse27', { title: 'Concurrent Task A' }),
        env.kanban.upsertCard('icse27', { title: 'Concurrent Task B' }),
      ]);
      expect(autoA.id).not.toBe(autoB.id);
      expect(new Set([autoA.id, autoB.id])).toEqual(new Set(['KB-02', 'KB-03']));

      // Malformed transient manual YAML must not crash syncFromDisk
      writeFileSync(
        join(env.store.missionSharedDir('icse27'), 'kanban', 'cards', 'KB-broken.yaml'),
        ': [invalid yaml',
        'utf8',
      );
      expect(() => env.kanban.syncFromDisk('icse27')).not.toThrow();
    } finally {
      env.cleanup();
    }
  });

  test('explicit takeover holds a ready node until handback and rejects stale releases', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);
      const term = await env.hc.terminalRun({ cwd: '/papers/icse27' });
      term.status = { state: 'idle' };
      env.store.patchNodeRuntime('icse27', 'writer', { address: term.address, sessionId: 'first' });
      const hold = await env.delivery.setDeliveryHold('icse27', 'writer', null);
      expect(hold).toBeTruthy();
      const input = {
        missionId: 'icse27', toNode: 'writer', fromNode: 'operator:superagent', content: 'update results',
      };
      env.delivery.enqueueMessage(input);
      expect((await env.delivery.flushTarget('icse27', 'writer')).status).toBe('deferred');
      expect(env.hc.sentMessages).toHaveLength(0);
      await env.delivery.setDeliveryHold('icse27', 'writer', hold);
      await env.delivery.flushTarget('icse27', 'writer');
      expect(env.hc.sentMessages).toHaveLength(1);

      const nextHold = await env.delivery.setDeliveryHold('icse27', 'writer', null);
      await expect(env.delivery.setDeliveryHold('icse27', 'writer', hold)).rejects.toThrow('状态已变化');
      const queued = env.delivery.enqueueMessage(input);
      env.store.patchNodeRuntime('icse27', 'writer', { sessionId: 'replacement' });
      await expect(env.delivery.setDeliveryHold('icse27', 'writer', nextHold)).rejects.toThrow('会话');
      expect(env.delivery.cancelMessage(queued.message_id).cancelled).toBe(true);
      await env.delivery.setDeliveryHold('icse27', 'writer', nextHold);
      await env.delivery.flushTarget('icse27', 'writer');
      expect(env.hc.sentMessages).toHaveLength(1);
    } finally {
      env.cleanup();
    }
  });

  test('Windows Codex sends one compact envelope and finishes a stranded paste only once', async () => {
    const env = createTestEnv('win32');
    try {
      env.store.createMission(env.sampleMission);
      const term = await env.hc.terminalRun({ cwd: '/papers/icse27' });
      term.status = { state: 'done', app: 'codex' };
      env.store.patchNodeRuntime('icse27', 'writer', { address: term.address });
      const keys: string[][] = [];
      env.hc.terminalSend = async (params) => {
        env.hc.sentMessages.push(params);
        const wrapped = params.text.slice(0, 70) + '\n  ' + params.text.slice(70);
        env.hc.setScreen(term.address, `› ${wrapped}\n\n  gpt-5.4 high · 78% left`);
        return { started: false, status: 'done', turn: term.turn };
      };
      Object.assign(env.hc, {
        terminalKeys: async (address: string, names: string[]) => {
          keys.push(names);
          env.hc.setTerminalStatus(address, { state: 'working', app: 'codex' });
        },
      });
      const content = '复查 PPTX 第 24 页。\r\n'.repeat(120) + '保留页尾 🖼';
      const receipt = env.delivery.enqueueMessage({
        missionId: 'icse27', fromNode: 'exp_manager', toNode: 'writer', content, expectsReply: true,
      });
      await env.delivery.flushTarget('icse27', 'writer');
      expect(env.hc.sentMessages).toHaveLength(1);
      const { text } = env.hc.sentMessages[0];
      expect(text).toContain(`<muho_msg id="${receipt.message_id}"`);
      expect(text).toContain('reply="muho send exp_manager');
      expect(text).toContain(`muho shared read ${receipt.spilled_path}`);
      expect(text).not.toMatch(/[\r\n]|复查/);
      expect(env.shared.read('icse27', receipt.spilled_path!).text).toBe(content);
      expect(keys).toEqual([['right', 'enter']]);
      expect(env.delivery.listMessages('icse27')[0].status).toBe('delivered');
    } finally {
      env.cleanup();
    }
  });

  test('a lost Windows submit receipt never replays the original text', async () => {
    const env = createTestEnv('win32');
    try {
      env.store.createMission(env.sampleMission);
      const term = await env.hc.terminalRun({ cwd: '/papers/icse27' });
      term.status = { state: 'idle', app: 'codex' };
      env.store.patchNodeRuntime('icse27', 'writer', { address: term.address });
      let attempts = 0;
      env.hc.terminalSend = async (params) => {
        env.hc.sentMessages.push(params);
        env.hc.setScreen(term.address, `› ${params.text}`);
        return { started: false, status: 'idle', turn: term.turn };
      };
      Object.assign(env.hc, {
        terminalKeys: async () => {
          attempts++;
          throw new Error('lost reply');
        },
      });
      env.delivery.enqueueMessage({
        missionId: 'icse27', fromNode: 'user:web', toNode: 'writer', content: '检查图表',
      });
      await env.delivery.flushTarget('icse27', 'writer');
      await env.delivery.sweepAllPending();
      expect(env.hc.sentMessages).toHaveLength(1);
      expect(attempts).toBe(1);
      expect(env.delivery.listMessages('icse27')[0].status).toBe('unconfirmed');
    } finally {
      env.cleanup();
    }
  });

  test('Windows preserves protected scheduler messages and the original remote delivery path', async () => {
    const env = createTestEnv('win32');
    try {
      env.store.createMission(env.sampleMission);
      env.delivery.setBeforeDeliverGuard(() => true);
      const content = '授权条件\n'.repeat(400);
      for (const toNode of ['writer', 'exp_r2']) {
        const term = await env.hc.terminalRun({ cwd: '/papers/icse27' });
        term.status = { state: 'idle', app: 'codex' };
        env.store.patchNodeRuntime('icse27', toNode, { address: term.address });
        const receipt = env.delivery.enqueueMessage({
          missionId: 'icse27', fromNode: 'user:web', toNode, content,
          check: toNode === 'writer' ? { kind: 'dispatch', cardId: 'KB-1', claimId: 'c' } : undefined,
        });
        await env.delivery.flushTarget('icse27', toNode);
        if (toNode === 'writer') {
          expect(receipt.spilled_path).toBeUndefined();
          expect(env.hc.sentMessages[0].text).toContain(`muho context --delivery ${receipt.message_id}`);
          expect(env.hc.sentMessages[0].text).not.toContain('授权条件');
          expect(env.delivery.readDelivery('icse27', toNode, receipt.message_id)?.body).toBe(content);
          expect(env.delivery.readDelivery('icse27', 'exp_manager', receipt.message_id)).toBeNull();
          expect(env.delivery.readDelivery('other', toNode, receipt.message_id)).toBeNull();
        } else {
          expect(env.hc.sentMessages[1].text).toContain('saved to shared/.messages/');
        }
      }
    } finally {
      env.cleanup();
    }
  });

  test('DeliveryEngine handles idle/done dual-state delivery, working queue coalescing into <muho_inbox>, spillover, and anti-ping-pong', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);

      // Seed writer (working initially) and exp_manager (done)
      const tWriter = await env.hc.terminalRun({
        cwd: '/papers/icse27',
        labels: { 'muho.mission': 'icse27', 'muho.node': 'writer' },
      });
      tWriter.status = { state: 'working' };
      env.store.patchNodeRuntime('icse27', 'writer', { address: tWriter.address });

      const tExp = await env.hc.terminalRun({
        cwd: '/code/icse27',
        labels: { 'muho.mission': 'icse27', 'muho.node': 'exp_manager' },
      });
      tExp.status = { state: 'done' };
      env.store.patchNodeRuntime('icse27', 'exp_manager', { address: tExp.address });

      // 1) Target `done`: delivers WITHOUT `if: 'idle'`
      env.delivery.enqueueMessage({
        missionId: 'icse27',
        fromNode: 'user:web',
        toNode: 'exp_manager',
        content: 'Start R2 ablation now',
      });
      await env.delivery.flushTarget('icse27', 'exp_manager');
      expect(env.hc.sentMessages).toHaveLength(1);
      expect(env.hc.sentMessages[0].if).toBeUndefined();
      expect(env.hc.sentMessages[0].text).toContain('<muho_msg ');
      expect(env.hc.sentMessages[0].text).toContain('reply="none"');

      // 2) Target `working`: two messages stay queued, then coalesce into <muho_inbox count="2"> on `done`
      const m1 = env.delivery.enqueueMessage({
        missionId: 'icse27',
        fromNode: 'exp_manager',
        toNode: 'writer',
        content: 'First update',
      });
      const m2 = env.delivery.enqueueMessage({
        missionId: 'icse27',
        fromNode: 'user:web',
        toNode: 'writer',
        content: 'A'.repeat(2600), // > 2 KiB triggers spillover!
      });
      expect(m1.status).toBe('queued');
      expect(m2.spilled_path).toMatch(/^\.messages\/M-/);

      const deferred = await env.delivery.flushTarget('icse27', 'writer');
      expect(deferred.status).toBe('deferred');
      expect(env.hc.sentMessages).toHaveLength(1);

      tWriter.status = { state: 'done' };
      const flushed = await env.delivery.flushTarget('icse27', 'writer');
      expect(flushed.status).toBe('delivered');
      expect(flushed.delivered).toBe(2);
      expect(env.hc.sentMessages).toHaveLength(2);
      expect(env.hc.sentMessages[1].text).toContain('<muho_inbox mission="icse27" count="2">');
      expect(env.hc.sentMessages[1].text).toContain('saved to shared/.messages/');

      // Verify delivery audit events carry preview and real fromNodes
      const events = env.store.listEvents('icse27', 50);
      const deliveredToExp = events.find(
        (e) => e.kind === 'message.delivered' && e.targetNode === 'exp_manager',
      );
      expect(deliveredToExp).toBeDefined();
      const expPayload = JSON.parse(deliveredToExp!.payloadJson) as Record<string, unknown>;
      expect(expPayload.preview).toBe('Start R2 ablation now');
      expect(expPayload.fromNodes).toEqual(['user:web']);

      const deliveredToWriter = events.find(
        (e) => e.kind === 'message.delivered' && e.targetNode === 'writer',
      );
      expect(deliveredToWriter).toBeDefined();
      const writerPayload = JSON.parse(deliveredToWriter!.payloadJson) as Record<string, unknown>;
      expect(writerPayload.fromNodes).toEqual(['exp_manager', 'user:web']);
      expect(String(writerPayload.preview)).toContain('First update');

      // 3) Anti-ping-pong circuit breaker: 4 alternating turns between writer <-> exp_manager blocks 5th
      const altPairs: Array<[string, string]> = [
        ['writer', 'exp_manager'],
        ['exp_manager', 'writer'],
        ['writer', 'exp_manager'],
        ['exp_manager', 'writer'],
      ];
      for (const [from, to] of altPairs) {
        env.delivery.enqueueMessage({
          missionId: 'icse27',
          fromNode: from,
          toNode: to,
          content: `ping ${from}->${to}`,
        });
      }
      expect(() =>
        env.delivery.enqueueMessage({
          missionId: 'icse27',
          fromNode: 'writer',
          toNode: 'exp_manager',
          content: '5th ping must trip breaker',
        }),
      ).toThrow(RateLimitedError);

      // Human intervention resets ping-pong streak
      env.delivery.enqueueMessage({
        missionId: 'icse27',
        fromNode: 'user:web',
        toNode: 'writer',
        content: 'Human guidance breaks the loop',
      });
      expect(() =>
        env.delivery.enqueueMessage({
          missionId: 'icse27',
          fromNode: 'writer',
          toNode: 'exp_manager',
          content: 'Allowed after human intervention',
        }),
      ).not.toThrow();
    } finally {
      env.cleanup();
    }
  });

  test('SubscriptionAndInboxService routes child blocked/idle_unreported to parent, root blocked to Inbox, and resolves ask-human', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);

      const tExp = await env.hc.terminalRun({ cwd: '/code/icse27' });
      tExp.status = { state: 'idle' };
      env.store.patchNodeRuntime('icse27', 'exp_manager', { address: tExp.address });

      const tR2 = await env.hc.terminalRun({ cwd: '/data/icse27' });
      tR2.status = { state: 'idle' };
      env.store.patchNodeRuntime('icse27', 'exp_r2', { address: tR2.address });

      env.subs.registerSubscription({
        missionId: 'icse27',
        parentNode: 'exp_manager',
        childNode: 'exp_r2',
      });

      // Child enters blocked -> notifies parent exp_manager
      const resBlocked = await env.subs.handleNodeTransition({
        missionId: 'icse27',
        nodeId: 'exp_r2',
        state: 'live',
        status: { state: 'blocked', kind: 'permission', msg: 'Allow bash?' },
        previousTurn: 0,
        currentTurn: 0,
      });
      expect(resBlocked.notifiedParents).toEqual(['exp_manager']);

      // ADR-0011 D4: Child finishes turn without reporting -> quiet (zero nagging messages to parent or child!)
      const resSilent = await env.subs.handleNodeTransition({
        missionId: 'icse27',
        nodeId: 'exp_r2',
        state: 'live',
        status: { state: 'done' },
        previousTurn: 0,
        currentTurn: 1,
        turnStartedAtMs: Date.now() + 10_000,
      });
      expect(resSilent.notifiedParents).toEqual([]);
      expect(resSilent.remindedChild).toBe(false);

      // Root node (writer, parent=null) blocked -> escalates to Priority Inbox
      const resRoot = await env.subs.handleNodeTransition({
        missionId: 'icse27',
        nodeId: 'writer',
        state: 'live',
        status: { state: 'blocked', kind: 'question', msg: 'Pick latex macro' },
        previousTurn: 0,
        currentTurn: 0,
      });
      expect(resRoot.createdInboxIds).toHaveLength(1);

      // ask-human + resolve delivers back to exp_manager
      const item = env.subs.createInboxItem({
        missionId: 'icse27',
        nodeId: 'exp_manager',
        title: 'CUDA OOM on batch=64',
        question: 'Switch to batch=32?',
        options: ['Use batch=32', 'Use grad accum'],
      });
      const resolved = env.subs.resolveInboxItem({
        missionId: 'icse27',
        itemId: item.id,
        resolutionText: 'Use batch=32 and log in AGENTS.md',
        actorNode: 'user:web',
      });
      expect(resolved.item.status).toBe('resolved');
      expect(resolved.deliveryMessageId).toBeTruthy();
      expect(() => env.subs.resolveInboxItem({
        missionId: 'icse27',
        itemId: item.id,
        resolutionText: 'Use grad accum',
        actorNode: 'user:feishu',
      })).toThrow('已处理');
      await env.delivery.flushTarget('icse27', 'exp_manager');
      expect(env.hc.sentMessages.some((m) => m.text.includes('Use batch=32'))).toBe(true);
      expect(env.hc.sentMessages.some((m) => m.text.includes('Use grad accum'))).toBe(false);
      expect(() => env.subs.resolveInboxItem({
        missionId: 'icse27',
        itemId: resRoot.createdInboxIds[0]!,
        resolutionText: 'yes',
      })).toThrow('终端');
      expect(env.subs.listInbox('icse27').map((i) => i.id)).toContain(resRoot.createdInboxIds[0]!);
    } finally {
      env.cleanup();
    }
  });

  test('Priority Inbox supports silent dismiss, markAllInboxRead, deleteInboxItem, and clearInbox without terminal spam', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);
      env.store.patchNodeRuntime('icse27', 'exp_manager', {
        address: 't1',
        reconcileState: 'synced',
        hcStatus: 'idle',
      });

      const a = env.subs.createInboxItem({
        missionId: 'icse27',
        nodeId: 'exp_manager',
        kind: 'error',
        title: 'Node "exp_manager" error',
        summary: 'Runtime error 1',
      });
      const b = env.subs.createInboxItem({
        missionId: 'icse27',
        nodeId: 'exp_manager',
        kind: 'need_human',
        title: 'Confirm step 2',
      });
      const c = env.subs.createInboxItem({
        missionId: 'icse27',
        nodeId: 'exp_manager',
        kind: 'error',
        title: 'Runtime error 2',
      });

      // Silent dismiss does NOT deliver to terminal
      const dismissed = env.subs.resolveInboxItem({
        missionId: 'icse27',
        itemId: a.id,
        resolutionText: '已读',
        deliver: false,
      });
      expect(dismissed.item.status).toBe('resolved');
      expect(dismissed.deliveryMessageId).toBeUndefined();
      expect(env.hc.sentMessages).toHaveLength(0);

      // Bulk acknowledgement must leave the outstanding question open.
      const readAll = env.subs.markAllInboxRead({ missionId: 'icse27' });
      expect(readAll.updatedCount).toBe(1);
      expect(env.subs.listInbox('icse27').map((item) => item.id)).toEqual([b.id]);
      expect(env.subs.listInbox('icse27', { includeResolved: true })).toHaveLength(3);
      expect(env.hc.sentMessages).toHaveLength(0);

      // Delete a single item
      const delOne = env.subs.deleteInboxItem({ missionId: 'icse27', itemId: b.id });
      expect(delOne.deleted).toBe(true);
      expect(env.subs.deleteInboxItem({ missionId: 'icse27', itemId: 'INB-missing' }).deleted).toBe(
        false,
      );
      expect(env.subs.listInbox('icse27', { includeResolved: true })).toHaveLength(2);

      // Add a fresh open item, then clear only resolved items
      const d = env.subs.createInboxItem({
        missionId: 'icse27',
        nodeId: 'exp_manager',
        kind: 'error',
        title: 'Fresh alert',
      });
      const clearedResolved = env.subs.clearInbox({ missionId: 'icse27', scope: 'resolved' });
      expect(clearedResolved.deletedCount).toBe(2);
      const remaining = env.subs.listInbox('icse27', { includeResolved: true });
      expect(remaining.map((r) => r.id)).toEqual([d.id]);

      // Clear all items
      const clearedAll = env.subs.clearInbox({ missionId: 'icse27', scope: 'all' });
      expect(clearedAll.deletedCount).toBe(1);
      expect(env.subs.listInbox('icse27', { includeResolved: true })).toHaveLength(0);
      expect(c.id).toBeTruthy();
    } finally {
      env.cleanup();
    }
  });

  test('Codex gated hooks preserve user hooks, PreToolUse blocks raw mutating hc, and SessionMirror syncs incrementally', async () => {
    const env = createTestEnv();
    try {
      env.store.createMission(env.sampleMission);

      const userHooks = JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-custom-hook' }] }],
        },
      });
      const merged = mergeGatedCodexHooks(userHooks);
      expect(merged.hooks?.SessionStart).toHaveLength(2);
      expect(merged.hooks?.SessionStart?.[0].hooks[0].command).toBe('echo user-custom-hook');
      expect(merged.hooks?.SessionStart?.[1].hooks[0].command).toContain('MUHO_NODE_TOKEN');
      // Idempotent re-merge does not duplicate Muho entries
      const reMerged = mergeGatedCodexHooks(JSON.stringify(merged));
      expect(reMerged.hooks?.SessionStart).toHaveLength(2);

      // Command-aware PreToolUse guard (including pipe, wrapper, and global flag bypasses)
      expect(evaluatePreToolUseCommand('hc send t2 "bypass"').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('echo hi | hc send t2 -').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('hc --json send t2 hi').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('env hc kill t3').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('hc run codex').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('hc kill t3').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('herdr-app do something').allowed).toBe(false);
      expect(evaluatePreToolUseCommand('hc ls --json').allowed).toBe(true);
      expect(evaluatePreToolUseCommand('hc exec --on gpu1 nvidia-smi').allowed).toBe(true);
      expect(evaluatePreToolUseCommand('hc file read --on gpu1 /tmp/a.log').allowed).toBe(true);
      expect(evaluatePreToolUseCommand('hc file --json read /tmp/a.log').allowed).toBe(true);
      expect(evaluatePreToolUseCommand('hc read t2').allowed).toBe(true);
      expect(evaluatePreToolUseCommand('hc machine ls').allowed).toBe(true);

      // Incremental 1-based line_offset session mirroring with secret redaction
      await env.hc.fileWrite({
        on: 'gpu1',
        path: '/remote/rollout.jsonl',
        data: '{"role":"user","text":"run exp"}\n{"role":"assistant","text":"Bearer secret-tok-999999"}',
      });
      env.mirror.bindSession({
        missionId: 'icse27',
        nodeId: 'exp_r2',
        machine: 'gpu1',
        sessionId: 'codex-s99',
        remotePath: '/remote/rollout.jsonl',
      });

      const s1 = await env.mirror.syncNodeSession('icse27', 'exp_r2');
      expect(s1?.appendedLines).toBe(2);
      expect(s1?.lineOffset).toBe(3);

      // Append a 3rd line remotely -> sync pulls ONLY line 3
      await env.hc.fileWrite({
        on: 'gpu1',
        path: '/remote/rollout.jsonl',
        data: '{"role":"user","text":"run exp"}\n{"role":"assistant","text":"Bearer secret-tok-999999"}\n{"role":"assistant","text":"done!"}',
      });
      const s2 = await env.mirror.syncNodeSession('icse27', 'exp_r2');
      expect(s2?.appendedLines).toBe(1);
      expect(s2?.lineOffset).toBe(4);

      const turns = env.mirror.readSessionTurns('icse27', 'exp_r2', 5);
      expect(turns.sessionId).toBe('codex-s99');
      expect(turns.turns).toHaveLength(3);
      expect(turns.turns[1].text).not.toContain('secret-tok-999999');
      expect(turns.turns[1].text).toContain('[REDACTED]');
    } finally {
      env.cleanup();
    }
  });

  test('TurnDiffService captures untracked files while excluding .pt weights, and TunnelManager selects 3 modes', async () => {
    const env = createTestEnv();
    const repoDir = mkdtempSync(join(tmpdir(), 'muho-git-'));
    try {
      // Wire MockHcClient.machineExec to run real local shell commands inside repoDir
      env.hc.execHandler = (params) => {
        const cmd = params.argv ? params.argv : ['/bin/sh', '-c', params.line ?? ''];
        const out = Bun.spawnSync(cmd, { cwd: params.cwd ?? repoDir });
        return {
          code: out.exitCode,
          signal: null,
          stdout: Buffer.from(out.stdout).toString('base64'),
          stderr: Buffer.from(out.stderr).toString('base64'),
          truncated: false,
          timed_out: false,
          ms: 5,
        };
      };

      // Initialize real git repo with 1 baseline commit
      Bun.spawnSync(['git', 'init'], { cwd: repoDir });
      Bun.spawnSync(['git', 'config', 'user.email', 'test@muho.local'], { cwd: repoDir });
      Bun.spawnSync(['git', 'config', 'user.name', 'Muho Test'], { cwd: repoDir });
      writeFileSync(join(repoDir, 'paper.tex'), 'baseline\n');
      Bun.spawnSync(['git', 'add', 'paper.tex'], { cwd: repoDir });
      Bun.spawnSync(['git', 'commit', '-m', 'init'], { cwd: repoDir });

      // Worktree creation + .git/info/exclude registration
      const wtPath = await ensureNodeWorktree({
        hc: env.hc,
        machine: 'local',
        repoPath: repoDir,
        missionId: 'icse27',
        nodeId: 'exp_r2',
      });
      expect(wtPath).toContain('.muho-worktrees/icse27/exp_r2');
      const excludeText = readFileSync(join(repoDir, '.git', 'info', 'exclude'), 'utf8');
      expect(excludeText).toContain('.muho-worktrees/');

      // Capture base snapshot, then create UNTRACKED rebuttal.md + ignored weights.pt
      const diffSvc = new TurnDiffService(env.hc);
      const base = await diffSvc.captureBaseSnapshot({
        machine: 'local',
        workspacePath: wtPath,
        missionId: 'icse27',
        nodeId: 'exp_r2',
      });
      expect(base?.tree).toBeTruthy();

      writeFileSync(join(wtPath, 'rebuttal.md'), 'R2 ablation improves +3.4%.\n');
      writeFileSync(join(wtPath, 'weights.pt'), 'binary-checkpoint');
      const turn1 = await diffSvc.captureTurnSnapshot({
        machine: 'local',
        workspacePath: wtPath,
        missionId: 'icse27',
        nodeId: 'exp_r2',
        turn: 1,
      });
      expect(turn1?.tree).toBeTruthy();

      const diff = await diffSvc.computeDiff({
        machine: 'local',
        workspacePath: wtPath,
        missionId: 'icse27',
        nodeId: 'exp_r2',
        scope: 'last_turn',
        lastTurn: 1,
      });
      expect(diff.files.some((f) => f.path === 'rebuttal.md')).toBe(true);
      expect(diff.files.some((f) => f.path === 'weights.pt')).toBe(false);
      expect(diff.diff).toContain('+R2 ablation improves +3.4%.');

      // Thin client script generation, POSIX sh -n syntax check, & delta push
      const thinScript = buildThinClientScript();
      expect(thinScript).toContain('--unix-socket');
      expect(thinScript).toContain('MUHO_NODE_TOKEN');
      const syntaxCheck = Bun.spawnSync(['/bin/sh', '-n'], {
        stdin: new TextEncoder().encode(thinScript),
      });
      expect(syntaxCheck.exitCode).toBe(0);
      const pushRes = await pushThinClientIfChanged({
        hc: env.hc,
        machine: 'gpu1',
        remoteBinPath: join(env.tempDir, 'remote-muho'),
      });
      expect(pushRes.updated).toBe(true);

      // TunnelManager 3-mode routing
      const spawnedSshCalls: string[][] = [];
      const tm = new TunnelManager({
        hc: env.hc,
        localPort: 3721,
        preferUnixSocket: true,
        spawnSsh: (args) => {
          spawnedSshCalls.push(args);
          return { kill: () => {}, exited: new Promise(() => {}) };
        },
      });
      expect(tm.selectRouteForMachine({ name: 'local', state: 'connected' }).mode).toBe('direct');
      const sshRoute = tm.selectRouteForMachine({
        name: 'gpu1',
        state: 'connected',
        target: 'user@gpu1',
        via: false,
      });
      expect(sshRoute.mode).toBe('ssh-reverse');
      expect(sshRoute.hubSock).toMatch(/^~\/\.muho\/r\/gpu1-[a-f0-9]{8}\/h\.sock$/);
      expect(
        tm.selectRouteForMachine({
          name: 'fly-box',
          state: 'connected',
          target: 'fly ssh',
          via: true,
        }).mode,
      ).toBe('hc-relay');

      const tmDirect = new TunnelManager({
        hc: env.hc,
        localPort: 3721,
        publicHubUrl: 'https://hub.tailnet.ts.net:3721/',
      });
      expect(
        tmDirect.selectRouteForMachine({ name: 'gpu1', state: 'connected', target: 'u@gpu1' }),
      ).toEqual({
        machine: 'gpu1',
        mode: 'direct',
        hubUrl: 'https://hub.tailnet.ts.net:3721',
        active: true,
      });

      // CodexAdapter.prepareRemoteAssets writes thin client, skill, and gated hooks, and prepends PATH
      // Isolate remote gpu1 $HOME inside env.tempDir so host ~/.agents/skills never causes a false sha256 cache hit
      const fakeRemoteHome = join(env.tempDir, 'gpu1-home');
      mkdirSync(fakeRemoteHome, { recursive: true });
      env.hc.execHandler = (params) => {
        const joined = (params.argv ?? []).join(' ');
        if (joined.includes('printf') && joined.includes('$HOME')) {
          return {
            code: 0,
            signal: null,
            stdout: Buffer.from(`${fakeRemoteHome}\n/usr/local/bin:/usr/bin:/bin\n`, 'utf8').toString(
              'base64',
            ),
            stderr: '',
            truncated: false,
            timed_out: false,
            ms: 1,
          };
        }
        return { code: 0, signal: null, stdout: '', stderr: '', truncated: false, timed_out: false, ms: 1 };
      };
      const adapter = new CodexAdapter();
      const assets = await adapter.prepareRemoteAssets(
        {
          missionId: 'icse27',
          node: env.sampleMission.nodes[2],
          effectiveWorkspacePath: wtPath,
          nodeToken: 'tok',
          hubSock: '/tmp/muho-gpu1/hub.sock',
          developerInstructions: 'rules',
        },
        env.hc,
      );
      expect(assets.remoteBinDir).toContain('.muho/bin');
      const launched = adapter.buildLaunchArgv(
        {
          missionId: 'icse27',
          node: env.sampleMission.nodes[2],
          effectiveWorkspacePath: wtPath,
          nodeToken: 'tok',
          hubSock: '/tmp/muho-gpu1/hub.sock',
          developerInstructions: 'rules',
        },
        assets,
      );
      expect(launched.env.PATH.startsWith(`${assets.remoteBinDir}:`)).toBe(true);
      const skillPath = assets.remoteBinDir.replace(/\.muho\/bin$/, '.agents/skills/muho/SKILL.md');
      const hooksPath = assets.remoteBinDir.replace(/\.muho\/bin$/, '.codex/hooks.json');
      const remoteSkill = await env.hc.fileRead({
        on: 'gpu1',
        path: skillPath,
      });
      expect(remoteSkill.text).toContain('Muho Coordination Skill');
      const remoteHooks = await env.hc.fileRead({ on: 'gpu1', path: hooksPath });
      expect(remoteHooks.text).toContain('MUHO_NODE_TOKEN');
      mkdirSync(join(env.tempDir, 'noop'), { recursive: true });
      tm.stopAll();
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      env.cleanup();
    }
  });
});
