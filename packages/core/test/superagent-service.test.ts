import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { runCli } from '../../cli/src/runner.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';
import { getHarnessAdapter } from '../src/harnesses/index.ts';
import { SUPERAGENT_OPERATOR_ID } from '../src/superagent/superagent-service.ts';

describe('ADR-0011 M2: Global SuperAgent Router runtime, JSONL transcript bridge, Tier-2 callbacks, and chained history recall', () => {
  const tmpDirs: string[] = [];
  const daemons: MuhoDaemon[] = [];

  function makeTmpDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (daemons.length > 0) {
      const d = daemons.pop();
      await d?.stop();
    }
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SuperAgent lazy-launches in $MUHO_HOME/superagent with MUHO_SUPERAGENT=1, injects [ui_focus], batches while busy, and isolates from legacy /operators', async () => {
    const home = makeTmpDir('muho-m2-sa-');
    const hc = new MockHcClient();
    const runCalls: Array<Parameters<typeof hc.terminalRun>[0]> = [];
    const origRun = hc.terminalRun.bind(hc);
    hc.terminalRun = async (params) => {
      runCalls.push(params);
      return origRun(params);
    };
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    expect(existsSync(join(home, 'superagent', 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(home, 'superagent', 'MEMORY.md'))).toBe(true);

    // Send user message with UI focus & @mention -> lazy-spawns _superagent and injects [ui_focus: ...]
    const sendRes = await fetch(`${info.url}/api/ui/superagent/messages`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        text: '@developer 检查一下 @Muho-Dev 的登录超时配置',
        focus_mission_id: 'Muho-Dev',
        focus_node_id: 'developer',
        mentions: [
          { raw: '@developer', kind: 'node', mission_id: 'Muho-Dev', node_id: 'developer' },
          { raw: '@Muho-Dev', kind: 'mission', mission_id: 'Muho-Dev', node_id: null },
        ],
      }),
    });
    expect(sendRes.status).toBe(201);
    const sendJson = (await sendRes.json()) as {
      ok: boolean;
      delivery: string;
      entry: { id: string; role: string };
    };
    expect(sendJson.delivery).toBe('sent');
    expect(sendJson.entry.id).toMatch(/^SAE-/);

    // Verify underlying hc terminal launched with MUHO_SUPERAGENT=1, no MUHO_NODE_TOKEN, & $MUHO_HOME/superagent cwd
    const opRow = daemon.store.getOperatorSession(SUPERAGENT_OPERATOR_ID);
    expect(opRow?.hcAddress).toBeTruthy();
    const allTerms = await hc.terminalList({ all: true });
    const saTerm = allTerms.find((t) => t.address === opRow?.hcAddress);
    const saLaunch = runCalls.find(
      (c) => c.labels?.['muho.operator_id'] === SUPERAGENT_OPERATOR_ID,
    );
    expect(saLaunch?.env?.MUHO_SUPERAGENT).toBe('1');
    expect(saLaunch?.env?.MUHO_SUPERAGENT_TOKEN).toBe(daemon.auth.secrets.superagentToken);
    expect(saLaunch?.env?.MUHO_NODE_TOKEN).toBeUndefined();
    expect(saLaunch?.cwd).toContain('superagent');
    expect(saLaunch?.argv?.join(' ')).toContain('muho superagent task route -');
    expect(hc.sentMessages[0]?.text).toContain(
      `[ui_focus: mission=Muho-Dev active_node=developer entry_id=${sendJson.entry.id} mentions=@developer->Muho-Dev/developer,@Muho-Dev->mission:Muho-Dev]`,
    );

    // Legacy /api/ui/operators list stays clean (does NOT expose internal `_superagent` singleton)
    const legacyOpsRes = await fetch(`${info.url}/api/ui/operators`, { headers: authHeaders });
    const legacyOpsJson = (await legacyOpsRes.json()) as { operators: Array<{ id: string }> };
    expect(legacyOpsJson.operators).toHaveLength(0);

    // While SuperAgent is `working`, two follow-up prompts queue and coalesce into a single batch on `idle`
    hc.setTerminalStatus(opRow!.hcAddress!, { state: 'working' });
    const q1 = await daemon.superagent.sendUserMessage({
      text: '补充：超时改成 15s',
      focusMissionId: 'Muho-Dev',
    });
    const q2 = await daemon.superagent.sendUserMessage({
      text: '顺便跑一下单测',
      focusMissionId: 'Muho-Dev',
    });
    expect(q1.delivery).toBe('queued');
    expect(q2.delivery).toBe('queued');
    expect(hc.sentMessages).toHaveLength(1);

    hc.setTerminalStatus(opRow!.hcAddress!, { state: 'idle' });
    await daemon.superagent.onRuntimeTransition('working', 'idle');
    expect(hc.sentMessages).toHaveLength(2);
    expect(hc.sentMessages[1]?.text).toContain('补充：超时改成 15s');
    expect(hc.sentMessages[1]?.text).toContain('顺便跑一下单测');
  });

  test('Deterministic CLI capture, Tier-1 vs Tier-2 event gate, [SILENT_ACK] folding, Epoch rotation, and chained `muho superagent history` work end-to-end', async () => {
    const home = makeTmpDir('muho-m2-flow-');
    const ws = makeTmpDir('muho-m2-ws2-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      superagentCallbackBatchMs: 0,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);

    const tTracked = await hc.terminalRun({ cwd: ws });
    tTracked.status = { state: 'working' };
    const tUntracked = await hc.terminalRun({ cwd: ws });
    tUntracked.status = { state: 'working' };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'Muho-Dev', name: 'Muho 开发', background: 'Core dev' },
        nodes: [
          {
            id: 'developer',
            description: 'Tracked worker',
            parent: null,
            hc: { machine: 'local', space: 'Muho-Dev', tag: 'dev', address: tTracked.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'dev' },
          },
          {
            id: 'other_worker',
            description: 'Untracked worker',
            parent: null,
            hc: { machine: 'local', space: 'Muho-Dev', tag: 'other', address: tUntracked.address },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'other' },
          },
        ],
      }),
    );
    daemon.store.patchNodeRuntime('Muho-Dev', 'developer', {
      address: tTracked.address,
      hcStatus: 'working',
      lastTurn: 2,
      reconcileState: 'synced',
    });
    daemon.store.patchNodeRuntime('Muho-Dev', 'other_worker', {
      address: tUntracked.address,
      hcStatus: 'working',
      lastTurn: 1,
      reconcileState: 'synced',
    });

    // 1) User sends instruction to SuperAgent
    const userMsg = await daemon.superagent.sendUserMessage({
      text: '@developer 把登录超时改成 15s',
      focusMissionId: 'Muho-Dev',
    });
    const saOp = daemon.store.getOperatorSession(SUPERAGENT_OPERATOR_ID)!;
    const saAddr = saOp.hcAddress!;

    // 2) Inside SuperAgent (`MUHO_SUPERAGENT=1`), it silently checks status, then dispatches `muho send`
    const runAsSuperAgent = async (args: string[], stdin = '') => {
      const out: string[] = [];
      const code = await runCli(args, {
        cwd: daemon.superagent.superagentDir,
        env: {
          MUHO_HOME: home,
          MUHO_SUPERAGENT: '1',
          MUHO_SUPERAGENT_TOKEN: daemon.auth.secrets.superagentToken,
        },
        isTty: false,
        stdout: (s) => out.push(s),
        stderr: () => {},
        readStdin: async () => stdin,
      });
      return { code, text: out.join('') };
    };

    const stRes = await runAsSuperAgent(['status', '-m', 'Muho-Dev']);
    expect(stRes.code).toBe(0);
    const task = '请将登录超时改为 15s 并跑通测试\n' + '保留约束。'.repeat(40) +
      '\n写入 `adr002-revision-response.md`，保留 $FOO 和 $(example)。';
    const sendRes = await runAsSuperAgent([
      'send',
      'developer',
      '-',
      '-m',
      'Muho-Dev',
    ], task);
    expect(sendRes.code).toBe(0);
    const sentReceipt = JSON.parse(sendRes.text) as { message_id: string };

    // Verify folded tool_loop capsule + visible delivery_track card were automatically recorded
    const entriesAfterSend = daemon.superagent.listEntries({ includeFolded: true });
    expect(entriesAfterSend.some((e) => e.kind === 'tool_loop' && e.visibility === 'folded')).toBe(
      true,
    );
    const trackCard = entriesAfterSend.find(
      (e) => e.kind === 'delivery_track' && e.linked_message_id === sentReceipt.message_id,
    );
    expect(trackCard).toBeDefined();
    expect(trackCard?.visibility).toBe('visible');
    expect(trackCard?.reply_to_id).toBe(userMsg.entry.id);
    expect(trackCard?.meta.status).toBe('queued');
    expect(trackCard?.meta.preview).toBe(task);
    expect(daemon.superagent.buildDeveloperInstructions()).toContain("<<'MUHO_TASK'");

    // 3) Bind mock local JSONL transcript for SuperAgent and verify incremental assistant turn ingestion
    const transcriptFile = join(home, 'superagent', 'mock-rollout.jsonl');
    writeFileSync(
      transcriptFile,
      `${JSON.stringify({
        type: 'response_item',
        payload: {
          role: 'assistant',
          content: [{ type: 'output_text', text: '已向 @developer 派发任务，等它空闲后会自动执行。' }],
        },
      })}\n`,
      'utf8',
    );
    daemon.superagent.bindSessionTranscript('ses-epoch-1', transcriptFile);
    const turn1 = await daemon.superagent.onRuntimeTransition('working', 'idle');
    expect(turn1.newEntries).toHaveLength(1);
    expect(turn1.newEntries[0]?.visibility).toBe('visible');
    expect(turn1.suppressNotification).toBe(false);

    // 4) Tier-1 vs Tier-2 Event Gate:
    // Untracked `other_worker` finishes turn 2 -> 0 messages sent to SuperAgent!
    const sentCountBefore = hc.sentMessages.filter((m) => m.terminal === saAddr).length;
    const wokeUntracked = daemon.superagent.onMissionNodeSettled({
      missionId: 'Muho-Dev',
      nodeId: 'other_worker',
      reason: 'turn_completed',
      turn: 2,
    });
    expect(wokeUntracked).toBe(false);
    expect(hc.sentMessages.filter((m) => m.terminal === saAddr)).toHaveLength(sentCountBefore);

    // Finishing the previous task cannot consume a queued delegation or an older target turn.
    const finishTurn = (turn: number) => daemon.superagent.onMissionNodeSettled({
      missionId: 'Muho-Dev', nodeId: 'developer', reason: 'turn_completed', turn,
    });
    expect(finishTurn(3)).toBe(false);
    tTracked.turn = 3;
    tTracked.status = { state: 'idle' };
    await daemon.delivery.flushTarget('Muho-Dev', 'developer');
    expect(hc.sentMessages.find((m) => m.terminal === tTracked.address)?.text).toContain(task);
    expect(finishTurn(3)).toBe(false);
    const wokeTracked = finishTurn(4);
    expect(wokeTracked).toBe(true);
    await Bun.sleep(20);
    const saPrompts = hc.sentMessages.filter((m) => m.terminal === saAddr);
    expect(saPrompts[saPrompts.length - 1]?.text).toContain('<muho_event kind="delegation_settled"');
    expect(saPrompts[saPrompts.length - 1]?.text).toContain('@Muho-Dev/developer');

    // 5) SuperAgent responds with `[SILENT_ACK]` -> folded silently, suppressNotification = true!
    writeFileSync(
      transcriptFile,
      `${readFileSync(transcriptFile, 'utf8')}${JSON.stringify({
        type: 'response_item',
        payload: {
          role: 'assistant',
          content: [{ type: 'output_text', text: '[SILENT_ACK]' }],
        },
      })}\n`,
      'utf8',
    );
    const turn2 = await daemon.superagent.onRuntimeTransition('working', 'idle');
    expect(turn2.newEntries).toHaveLength(1);
    expect(turn2.newEntries[0]?.kind).toBe('silent_ack');
    expect(turn2.newEntries[0]?.visibility).toBe('folded');
    expect(turn2.suppressNotification).toBe(true);

    // Visible entries exclude folded tool_loop, delegation_event, and silent_ack!
    const visibleOnly = daemon.superagent.listEntries({ includeFolded: false });
    expect(visibleOnly.some((e) => e.kind === 'silent_ack')).toBe(false);
    expect(visibleOnly.some((e) => e.kind === 'tool_loop')).toBe(false);

    // 6) Rotate session via CLI (`muho superagent rotate`) -> saves MEMORY.md & keeps history searchable via `muho superagent history --around`
    const rotRes = await runAsSuperAgent([
      'superagent',
      'rotate',
      '--summary',
      'Muho-Dev 登录超时已派给 developer 改为 15s。',
    ]);
    expect(rotRes.code).toBe(0);
    expect(daemon.superagent.readMemoryMd()).toContain('登录超时已派给 developer 改为 15s');

    const histRes = await runAsSuperAgent([
      'superagent',
      'history',
      '--around',
      trackCard!.id,
    ]);
    expect(histRes.code).toBe(0);
    const histJson = JSON.parse(histRes.text) as {
      entries: Array<{ id: string }>;
      replyChain: Array<{ id: string }>;
    };
    expect(histJson.entries.some((e) => e.id === userMsg.entry.id)).toBe(true);
    expect(histJson.replyChain.map((e) => e.id)).toEqual([userMsg.entry.id, trackCard!.id]);

    // 7) Managed Node mode is strictly forbidden from calling `muho superagent` (exit code 4)
    const nodeBlockedCode = await runCli(['superagent', 'status'], {
      cwd: ws,
      env: { MUHO_HOME: home, MUHO_NODE_TOKEN: 'tok-managed-node' },
      isTty: false,
      stdout: () => {},
      stderr: () => {},
      readStdin: async () => '',
    });
    expect(nodeBlockedCode).toBe(4);
  });

  test('Daemon restart restores transcript cursor (indexed & legacy), prevents replaying old bot turns after a new user message, and coalesces concurrent sync calls', async () => {
    const home = makeTmpDir('muho-sa-restart-');
    const hc = new MockHcClient();
    const daemon1 = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      superagentCallbackBatchMs: 0,
    });
    daemons.push(daemon1);
    await daemon1.start(0);

    const transcriptFile = join(home, 'superagent', 'persist-rollout.jsonl');
    const turnLine = (role: 'user' | 'assistant', text: string) =>
      JSON.stringify({
        type: 'response_item',
        payload: {
          role,
          content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
        },
      });

    // Turn 1: user asks, bot replies (with indexed transcript_turn_index)
    const u1 = await daemon1.superagent.sendUserMessage({ text: '第一条问题' });
    writeFileSync(
      transcriptFile,
      [turnLine('user', '第一条问题'), turnLine('assistant', '第一条回复'), turnLine('assistant', '[SILENT_ACK]')].join('\n') + '\n',
      'utf8',
    );
    daemon1.superagent.bindSessionTranscript('ses-persist-1', transcriptFile);

    // Concurrent sync calls coalesce cleanly -> each assistant turn appended exactly once
    const [syncA, syncB] = await Promise.all([
      daemon1.superagent.syncTranscriptFromHarness(),
      daemon1.superagent.syncTranscriptFromHarness(),
    ]);
    expect(syncA).toBeDefined();
    expect(syncB).toBeDefined();
    const afterFirst = daemon1.superagent.listEntries({ includeFolded: true });
    expect(afterFirst.filter((e) => e.content === '第一条回复')).toHaveLength(1);
    expect(afterFirst.filter((e) => e.kind === 'silent_ack')).toHaveLength(1);

    // Stop daemon 1 and start daemon 2 against the SAME muhoHome / SQLite DB
    await daemon1.stop();
    daemons.pop();

    const daemon2 = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      superagentCallbackBatchMs: 0,
    });
    daemons.push(daemon2);
    await daemon2.start(0);

    // User sends message 2 AFTER restart; old transcript turns MUST NOT replay after u2!
    const u2 = await daemon2.superagent.sendUserMessage({ text: '第二条问题' });
    expect(u2.entry.created_at).toBeGreaterThan(afterFirst[afterFirst.length - 1]!.created_at);
    daemon2.superagent.bindSessionTranscript('ses-persist-1', transcriptFile);
    const replay = await daemon2.superagent.syncTranscriptFromHarness();
    expect(replay).toHaveLength(0);

    // Append new assistant turn 2 -> ingested cleanly AFTER u2 with reply_to_id = u2.id
    writeFileSync(
      transcriptFile,
      readFileSync(transcriptFile, 'utf8') + turnLine('assistant', '第二条回复') + '\n',
      'utf8',
    );
    const nextTurns = await daemon2.superagent.syncTranscriptFromHarness();
    expect(nextTurns).toHaveLength(1);
    expect(nextTurns[0]?.content).toBe('第二条回复');
    expect(nextTurns[0]?.reply_to_id).toBe(u2.entry.id);

    const finalEntries = daemon2.superagent.listEntries({ includeFolded: true });
    expect(finalEntries.map((e) => e.id)).toEqual([
      u1.entry.id,
      afterFirst[1]!.id,
      afterFirst[2]!.id,
      u2.entry.id,
      nextTurns[0]!.id,
    ]);
    for (let i = 1; i < finalEntries.length; i += 1) {
      expect(finalEntries[i]!.created_at).toBeGreaterThan(finalEntries[i - 1]!.created_at);
    }

    // Legacy DB rows (no transcript_turn_index metadata) also skip already-persisted prefix on re-bind
    const legacyTranscript = join(home, 'superagent', 'legacy-rollout.jsonl');
    writeFileSync(
      legacyTranscript,
      [turnLine('user', '旧问题'), turnLine('assistant', '旧回复')].join('\n') + '\n',
      'utf8',
    );
    daemon2.superagent.appendEntry({
      role: 'assistant',
      kind: 'chat',
      visibility: 'visible',
      epochSessionId: 'ses-legacy-1',
      content: '旧回复',
    });
    const uLegacy = await daemon2.superagent.sendUserMessage({ text: '重启后新问题' });
    daemon2.superagent.bindSessionTranscript('ses-legacy-1', legacyTranscript);
    const legacyReplay = await daemon2.superagent.syncTranscriptFromHarness();
    expect(legacyReplay).toHaveLength(0);

    // Append a genuinely new reply to legacy session -> only the new reply arrives after uLegacy
    writeFileSync(
      legacyTranscript,
      readFileSync(legacyTranscript, 'utf8') + turnLine('assistant', '新回复') + '\n',
      'utf8',
    );
    const legacyNew = await daemon2.superagent.syncTranscriptFromHarness();
    expect(legacyNew).toHaveLength(1);
    expect(legacyNew[0]?.content).toBe('新回复');
    expect(legacyNew[0]?.created_at).toBeGreaterThan(uLegacy.entry.created_at);

    // Even when the first persisted legacy row doesn't match turns[0], later substantial
    // turns already in SQLite still advance the cursor instead of replaying from turn 0.
    const gappedTranscript = join(home, 'superagent', 'gapped-rollout.jsonl');
    writeFileSync(
      gappedTranscript,
      [
        turnLine('user', '老任务'),
        turnLine('assistant', '执行步骤 1'),
        turnLine('assistant', '全部完成。已删除旧节点。'),
      ].join('\n') + '\n',
      'utf8',
    );
    daemon2.superagent.appendEntry({
      role: 'assistant',
      kind: 'chat',
      visibility: 'visible',
      epochSessionId: 'ses-gapped-1',
      content: 'DB 里存在但 JSONL 开头没有的历史记录',
    });
    daemon2.superagent.appendEntry({
      role: 'assistant',
      kind: 'chat',
      visibility: 'visible',
      epochSessionId: 'ses-gapped-1',
      content: '全部完成。已删除旧节点。',
    });
    const uGapped = await daemon2.superagent.sendUserMessage({ text: '你当前所在节点和任务是哪？' });
    daemon2.superagent.bindSessionTranscript('ses-gapped-1', gappedTranscript);
    const gappedReplay = await daemon2.superagent.syncTranscriptFromHarness();
    expect(gappedReplay).toHaveLength(0);
    const afterGapped = daemon2.superagent.listEntries({ includeFolded: true });
    expect(afterGapped[afterGapped.length - 1]?.id).toBe(uGapped.entry.id);
  });

  test('OPT-3: routine transcript poll skips unchanged file, re-reads on change/rebind, and force-reads on settlement or explicit force', async () => {
    const home = makeTmpDir('muho-sa-opt3-');
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
      superagentCallbackBatchMs: 0,
    });
    daemons.push(daemon);
    await daemon.start(0);

    const transcriptFile = join(home, 'superagent', 'opt3-rollout.jsonl');
    const turnLine = (role: 'user' | 'assistant', text: string) =>
      JSON.stringify({
        type: 'response_item',
        payload: {
          role,
          content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
        },
      });

    const u1 = await daemon.superagent.sendUserMessage({ text: '检查状态' });
    writeFileSync(
      transcriptFile,
      `${turnLine('user', '检查状态')}\n${turnLine('assistant', '阶段输出 A')}\n`,
      'utf8',
    );
    daemon.superagent.bindSessionTranscript('ses-opt3-1', transcriptFile);

    const ingestSpy = spyOn(daemon.superagent, 'ingestRawTranscript');
    const normalizeSpy = spyOn(getHarnessAdapter('codex'), 'normalizeSessionTurns');
    try {
      // 1) Initial sync reads and ingests turn 1
      const first = await daemon.superagent.syncTranscriptFromHarness();
      expect(first).toHaveLength(1);
      expect(first[0]?.content).toBe('阶段输出 A');
      expect(ingestSpy).toHaveBeenCalledTimes(1);
      expect(normalizeSpy).toHaveBeenCalledTimes(1);

      // 2) Unchanged file on subsequent routine polls skips read & parse completely
      expect(await daemon.superagent.syncTranscriptFromHarness()).toEqual([]);
      expect(await daemon.superagent.syncTranscriptFromHarness()).toEqual([]);
      expect(ingestSpy).toHaveBeenCalledTimes(1);
      expect(normalizeSpy).toHaveBeenCalledTimes(1);

      // 3) File changes -> routine poll detects stat change and ingests new reply
      writeFileSync(
        transcriptFile,
        `${readFileSync(transcriptFile, 'utf8')}${turnLine('assistant', '阶段输出 B')}\n`,
        'utf8',
      );
      const second = await daemon.superagent.syncTranscriptFromHarness();
      expect(second).toHaveLength(1);
      expect(second[0]?.content).toBe('阶段输出 B');
      expect(second[0]?.reply_to_id).toBe(u1.entry.id);
      expect(ingestSpy).toHaveBeenCalledTimes(2);
      expect(normalizeSpy).toHaveBeenCalledTimes(2);

      // 4) Explicit { force: true } re-reads even when file stat is unchanged
      expect(await daemon.superagent.syncTranscriptFromHarness({ force: true })).toEqual([]);
      expect(ingestSpy).toHaveBeenCalledTimes(3);
      expect(normalizeSpy).toHaveBeenCalledTimes(3);

      // 5) Same-size in-place rewrite with preserved timestamps (worst-case AGY/coarse-fs edge case)
      //    still gets picked up by forced settlement sync (onRuntimeTransition working -> done).
      const beforeRewrite = statSync(transcriptFile);
      const contentWithPlaceholder = `${turnLine('user', '检查状态')}\n${turnLine('assistant', '阶段输出 A')}\n${turnLine('assistant', '阶段输出 B')}\n`;
      const sameLenRewrite = `${turnLine('user', '检查状态')}\n${turnLine('assistant', '阶段输出 A')}\n${turnLine('assistant', '阶段输出 C')}\n`;
      expect(Buffer.byteLength(sameLenRewrite)).toBe(Buffer.byteLength(contentWithPlaceholder));
      writeFileSync(transcriptFile, sameLenRewrite, 'utf8');
      utimesSync(transcriptFile, beforeRewrite.atime, beforeRewrite.mtime);
      // Force settlement via onRuntimeTransition('working', 'done')
      const settled = await daemon.superagent.onRuntimeTransition('working', 'done');
      expect(settled.newEntries).toEqual([]); // already past syncedTurnCount=3, no duplicates
      expect(ingestSpy).toHaveBeenCalledTimes(4);

      // 6) Re-binding invalidates cached signature so the next routine sync re-reads
      daemon.superagent.bindSessionTranscript('ses-opt3-1', transcriptFile);
      expect(await daemon.superagent.syncTranscriptFromHarness()).toEqual([]);
      expect(ingestSpy).toHaveBeenCalledTimes(5);
      // And once cached again, subsequent unchanged poll skips
      expect(await daemon.superagent.syncTranscriptFromHarness()).toEqual([]);
      expect(ingestSpy).toHaveBeenCalledTimes(5);
    } finally {
      ingestSpy.mockRestore();
      normalizeSpy.mockRestore();
    }
  });
});
