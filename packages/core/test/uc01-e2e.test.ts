import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MuhoDaemon } from '../src/index.ts';

/**
 * End-to-End Acceptance Test for UC-01: ICSE 2027 Paper Rebuttal (6-Stage Swimlane)
 * See docs/flows/uc01-paper-rebuttal.md.
 */
describe('UC-01 End-to-End Acceptance: ICSE 2027 Paper Rebuttal (6 Stages)', () => {
  test('executes all 6 stages across REST, Agent APIs, Kanban, Shared, Diff, Inbox, AGENTS.md, and Reconcile', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-uc01-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'muho-uc01-repo-'));

    // Initialize a real git repository for Stage 4 Diff Review
    Bun.spawnSync(['git', 'init'], { cwd: repoDir });
    Bun.spawnSync(['git', 'config', 'user.email', 'uc01@muho.local'], { cwd: repoDir });
    Bun.spawnSync(['git', 'config', 'user.name', 'UC01 Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'train.py'), 'BATCH_SIZE = 64\n');
    Bun.spawnSync(['git', 'add', 'train.py'], { cwd: repoDir });
    Bun.spawnSync(['git', 'commit', '-m', 'baseline'], { cwd: repoDir });

    const hc = new MockHcClient({
      machines: [{ name: 'gpu1.tailnet', state: 'connected', target: 'user@gpu1' }],
    });
    hc.execHandler = (params) => {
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

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    const base = info.url;
    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    const agentPost = async (token: string, path: string, body: unknown) => {
      const identity = daemon.auth.verifyNodeToken(`Bearer ${token}`)!;
      const launchId = daemon.store.getNodeRow(identity.missionId, identity.nodeId)?.sessionLaunchId;
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
          ...(launchId ? { 'X-Muho-Launch-Id': launchId } : {}) },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };

    try {
      // =========================================================================
      // STAGE 1: Initialize Mission, put reviews in shared/, align writer & exp_manager, create Kanban cards
      // =========================================================================
      const createRes = await fetch(`${base}/api/ui/missions`, {
        method: 'POST',
        headers: uiHeaders,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: {
              id: 'icse27-rebuttal',
              name: 'ICSE 2027 Paper Rebuttal',
              background:
                'Address Reviewer R1, R2, R3 with controlled ablations and paper revision.',
            },
            nodes: [
              {
                id: 'writer',
                description: 'Paper writing & rebuttal',
                parent: null,
                hc: { machine: 'local', space: 'icse27', tag: 'writing', address: null },
                workspace: { path: repoDir, isolation: 'none' },
                agent: { client: 'codex', session_id: null, role: 'writer' },
              },
              {
                id: 'exp_manager',
                description: 'Experiment coordinator',
                parent: null,
                hc: { machine: 'local', space: 'icse27', tag: 'exp', address: null },
                workspace: { path: repoDir, isolation: 'none' },
                agent: { client: 'codex', session_id: null, role: 'exp-manager' },
                permissions: { spawn_machines: ['local', 'gpu1.tailnet'] },
              },
            ],
            shared: { dir: 'shared' },
          },
        }),
      });
      expect(createRes.status).toBe(201);

      // Put reviews in shared/
      const writeReviews = await fetch(`${base}/api/ui/missions/icse27-rebuttal/shared/file`, {
        method: 'PUT',
        headers: uiHeaders,
        body: JSON.stringify({
          path: 'reviews.md',
          content: 'R2: Provide Module-X ablation.\nR3: Report seq=8192 latency & VRAM.',
        }),
      });
      expect(writeReviews.status).toBe(200);

      // Reconcile -> spawns writer & exp_manager
      const rec1 = await fetch(`${base}/api/ui/missions/icse27-rebuttal/reconcile?dry_run=false`, {
        method: 'POST',
        headers: uiHeaders,
      });
      expect(rec1.status).toBe(200);

      // Bind deterministic session IDs via SessionStart hook
      const writerTok = daemon.auth.issueNodeToken('icse27-rebuttal', 'writer');
      const expMgrTok = daemon.auth.issueNodeToken('icse27-rebuttal', 'exp_manager');
      await agentPost(writerTok, '/api/agent/hook/session-start', {
        session_id: 'sess-writer-01',
        transcript_path: '/tmp/writer.jsonl',
      });
      await agentPost(expMgrTok, '/api/agent/hook/session-start', {
        session_id: 'sess-expmgr-01',
        transcript_path: '/tmp/expmgr.jsonl',
      });

      // Add Kanban custom field `reviewer` & create cards KB-01, KB-02
      await fetch(`${base}/api/ui/missions/icse27-rebuttal/kanban/schema`, {
        method: 'PATCH',
        headers: uiHeaders,
        body: JSON.stringify({
          addField: { name: 'reviewer', type: 'enum', values: ['R1', 'R2', 'R3'] },
        }),
      });
      await fetch(`${base}/api/ui/missions/icse27-rebuttal/kanban/cards`, {
        method: 'POST',
        headers: uiHeaders,
        body: JSON.stringify({
          id: 'KB-01',
          title: 'R2 Module-X Ablation',
          priority: 'P0',
          status: 'todo',
          assignee_node: 'exp_manager',
          fields: { reviewer: 'R2' },
        }),
      });

      // =========================================================================
      // STAGE 2: Parallel Delegation (exp_executor_r2, exp_executor_r3) + Pure Terminal (exp_runner_r2)
      // =========================================================================
      const delR2 = await agentPost(expMgrTok, '/api/agent/delegate', {
        node_id: 'exp_executor_r2',
        machine: 'gpu1.tailnet',
        workspace: repoDir,
        worktree: true,
        tag: 'exp-r2',
        role: 'R2 core ablation',
        task: 'Ablate Module-X and write shared/r2_results.md',
      });
      expect(delR2.status).toBe(201);

      const delR3 = await agentPost(expMgrTok, '/api/agent/delegate', {
        node_id: 'exp_executor_r3',
        machine: 'gpu1.tailnet',
        workspace: repoDir,
        worktree: true,
        tag: 'exp-r3',
        role: 'R3 long-sequence latency/VRAM benchmark',
        task: 'Benchmark seq=8192 with batch=64',
      });
      expect(delR3.status).toBe(201);

      const r2Tok = daemon.auth.issueNodeToken('icse27-rebuttal', 'exp_executor_r2');

      // exp_executor_r2 spawns pure terminal exp_runner_r2 inheriting its worktree
      const spawnRunner = await agentPost(r2Tok, '/api/agent/spawn-terminal', {
        node_id: 'exp_runner_r2',
        cmd: 'python train.py --ablate module_x',
      });
      expect(spawnRunner.status).toBe(201);

      // Verify exp_runner_r2 inherited exp_executor_r2's git-worktree effective workspace!
      const r2Row = daemon.store.getNodeRow('icse27-rebuttal', 'exp_executor_r2');
      const runnerRow = daemon.store.getNodeRow('icse27-rebuttal', 'exp_runner_r2');
      expect(r2Row?.effectiveWorkspacePath).toContain(
        '.muho-worktrees/icse27-rebuttal/exp_executor_r2',
      );
      expect(runnerRow?.effectiveWorkspacePath).toBe(r2Row?.effectiveWorkspacePath);
      expect(runnerRow?.client).toBeNull();

      // Pure Terminal nodes MUST reject `muho send` (agent messages) and use `muho terminal exec`
      const sendToTerm = await agentPost(r2Tok, '/api/agent/send', {
        to: 'exp_runner_r2',
        content: 'echo should-not-wrap',
      });
      expect(sendToTerm.status).toBe(400);
      expect((sendToTerm.data.error as { kind: string; hint?: string }).kind).toBe('invalid_params');
      expect((sendToTerm.data.error as { hint?: string }).hint).toContain('muho terminal exec');

      const uiSendToTerm = await fetch(
        `${base}/api/ui/missions/icse27-rebuttal/nodes/exp_runner_r2/send`,
        {
          method: 'POST',
          headers: uiHeaders,
          body: JSON.stringify({ content: 'echo should-not-wrap' }),
        },
      );
      expect(uiSendToTerm.status).toBe(400);

      // `terminal exec` rejects Agent nodes and guides to `muho send`
      const execOnAgent = await agentPost(r2Tok, '/api/agent/terminal/exec', {
        target: 'exp_manager',
        command: 'ls',
      });
      expect(execOnAgent.status).toBe(400);
      expect((execOnAgent.data.error as { hint?: string }).hint).toContain('muho send');

      // `terminal exec` sends raw command text without <muho_msg> envelope and audits `terminal.exec`
      const execOnTerm = await agentPost(r2Tok, '/api/agent/terminal/exec', {
        target: 'exp_runner_r2',
        command: 'echo "__EXEC_OK__"',
      });
      expect(execOnTerm.status).toBe(200);
      expect(execOnTerm.data.ok).toBe(true);
      const runnerSent = hc.sentMessages.filter((s) => s.terminal === runnerRow?.hcAddress);
      expect(runnerSent.some((s) => s.text === 'echo "__EXEC_OK__"')).toBe(true);
      expect(runnerSent.some((s) => s.text.includes('<muho_msg'))).toBe(false);

      const uiExecOnTerm = await fetch(
        `${base}/api/ui/missions/icse27-rebuttal/nodes/exp_runner_r2/terminal-exec`,
        {
          method: 'POST',
          headers: uiHeaders,
          body: JSON.stringify({ command: 'pwd', from: 'operator:cli' }),
        },
      );
      expect(uiExecOnTerm.status).toBe(200);

      const execEvents = daemon.store
        .listEvents('icse27-rebuttal', 50)
        .filter((e) => e.kind === 'terminal.exec' && e.targetNode === 'exp_runner_r2');
      expect(execEvents.length).toBeGreaterThanOrEqual(2);
      expect(
        daemon.delivery.listMessages('icse27-rebuttal', 100).some((m) => m.toNode === 'exp_runner_r2'),
      ).toBe(false);

      // =========================================================================
      // STAGE 3: Progress report + exp_verifier independent verification via session read
      // =========================================================================
      await agentPost(r2Tok, '/api/agent/shared/write', {
        path: 'r2_results.md',
        content: 'Module-X ablation: F1=91.4% (+3.4% over baseline).',
      });
      await agentPost(r2Tok, '/api/agent/send', {
        to: 'exp_manager',
        content: 'R2 ablation finished, results in shared/r2_results.md',
      });

      // Mirror exp_executor_r2 session transcript and let exp_verifier read it
      await hc.fileWrite({
        on: 'gpu1.tailnet',
        path: '/remote/r2-rollout.jsonl',
        data: '{"role":"user","text":"Ablate Module-X"}\n{"role":"assistant","text":"Verified F1=91.4%"}',
      });
      await agentPost(r2Tok, '/api/agent/hook/session-start', {
        session_id: 'sess-r2-01',
        transcript_path: '/remote/r2-rollout.jsonl',
      });

      const delVerifier = await agentPost(expMgrTok, '/api/agent/delegate', {
        node_id: 'exp_verifier',
        machine: 'gpu1.tailnet',
        workspace: repoDir,
        tag: 'verify',
        role: 'Verify executor changes and session transcripts',
      });
      expect(delVerifier.status).toBe(201);
      const verifierTok = daemon.auth.issueNodeToken('icse27-rebuttal', 'exp_verifier');
      const sessRead = await agentPost(verifierTok, '/api/agent/session/read', {
        target: 'exp_executor_r2',
        tail: 5,
      });
      expect(sessRead.status).toBe(200);
      expect(
        (sessRead.data.turns as Array<{ text: string }>).some((t) => t.text.includes('F1=91.4%')),
      ).toBe(true);

      // =========================================================================
      // STAGE 4: R3 CUDA OOM -> ask-human -> Diff Review -> Resolve Inbox + Update AGENTS.md
      // =========================================================================
      const r3Row = daemon.store.getNodeRow('icse27-rebuttal', 'exp_executor_r3');
      writeFileSync(
        join(r3Row?.effectiveWorkspacePath ?? repoDir, 'train.py'),
        'BATCH_SIZE = 32\n',
      );
      writeFileSync(
        join(r3Row?.effectiveWorkspacePath ?? repoDir, 'oom_notes.md'),
        'OOM at batch=64\n',
      );

      const askRes = await agentPost(expMgrTok, '/api/agent/ask-human', {
        title: 'R3 eval batch=64 triggered CUDA OOM',
        summary: '80GB A100 OOM at seq=8192; batch=32 uses 53GB',
        question: 'Approve switching to batch=32 and recording in AGENTS.md?',
        options: ['Approve batch=32 & update AGENTS.md', 'Use gradient accumulation'],
      });
      expect(askRes.status).toBe(201);
      const inboxId = (askRes.data.item as { id: string }).id;

      // User inspects R3's Diff (captures BOTH modified train.py AND untracked oom_notes.md!)
      const diffRes = await fetch(
        `${base}/api/ui/missions/icse27-rebuttal/nodes/exp_executor_r3/diff?scope=full`,
        { headers: uiHeaders },
      );
      expect(diffRes.status).toBe(200);
      const diffJson = (await diffRes.json()) as {
        files: Array<{ path: string }>;
        diff: string;
      };
      expect(diffJson.files.some((f) => f.path === 'train.py')).toBe(true);
      expect(diffJson.files.some((f) => f.path === 'oom_notes.md')).toBe(true);
      expect(diffJson.diff).toContain('+BATCH_SIZE = 32');

      // User posts line diff comment, resolves Inbox, and broadcasts updated AGENTS.md
      const commentRes = await fetch(
        `${base}/api/ui/missions/icse27-rebuttal/nodes/exp_executor_r3/diff-comments`,
        {
          method: 'POST',
          headers: uiHeaders,
          body: JSON.stringify({ file: 'train.py', line: 1, comment: 'LGTM, use batch=32' }),
        },
      );
      expect(commentRes.status).toBe(202);

      const agentsRes = await fetch(`${base}/api/ui/missions/icse27-rebuttal/agents-md`, {
        method: 'PUT',
        headers: uiHeaders,
        body: JSON.stringify({
          content: '# ICSE 2027 Rules\n- R3 long-sequence runs must use batch=32 on 80GB A100.\n',
          broadcast: true,
        }),
      });
      expect(agentsRes.status).toBe(200);
      const allMsgsAfterBroadcast = daemon.delivery.listMessages('icse27-rebuttal', 100);
      expect(
        allMsgsAfterBroadcast.some((m) => m.toNode === 'writer' && m.body.includes('AGENTS.md')),
      ).toBe(true);
      expect(
        allMsgsAfterBroadcast.some(
          (m) => m.toNode === 'exp_runner_r2' && m.body.includes('AGENTS.md'),
        ),
      ).toBe(false);

      const resolveRes = await fetch(
        `${base}/api/ui/missions/icse27-rebuttal/inbox/${inboxId}/resolve`,
        {
          method: 'POST',
          headers: uiHeaders,
          body: JSON.stringify({ reply: 'Approved batch=32 and updated AGENTS.md.' }),
        },
      );
      expect(resolveRes.status).toBe(200);

      // =========================================================================
      // STAGE 5: Close experiments, update Kanban, horizontal non-interrupting notify to working writer
      // =========================================================================
      const kbDone = await agentPost(expMgrTok, '/api/agent/kanban/upsert', {
        id: 'KB-01',
        status: 'done',
        artifacts: ['shared/r2_results.md'],
      });
      expect(kbDone.status).toBe(200);

      // Simulate writer is `working` -> 2+ messages queue safely; then finishes to `done` -> coalesced <muho_inbox> delivery!
      const writerRow = daemon.store.getNodeRow('icse27-rebuttal', 'writer');
      const writerTerm = await hc.terminalGet(writerRow?.hcAddress as string);
      writerTerm.status = { state: 'working' };

      await agentPost(expMgrTok, '/api/agent/send', {
        to: 'writer',
        content: 'R2 verified in shared/r2_results.md, ready for Section 4.3.',
      });
      await agentPost(expMgrTok, '/api/agent/send', {
        to: 'writer',
        content: 'Please also cite Table 4 latency reduction in the rebuttal letter.',
      });
      const deferredFlush = await daemon.delivery.flushTarget('icse27-rebuttal', 'writer');
      expect(deferredFlush.status).toBe('deferred');

      writerTerm.status = { state: 'done' };
      const deliveredFlush = await daemon.delivery.flushTarget('icse27-rebuttal', 'writer');
      expect(deliveredFlush.status).toBe('delivered');
      expect(
        hc.sentMessages.some(
          (m) =>
            m.text.includes('<muho_inbox') &&
            m.text.includes('shared/r2_results.md') &&
            m.text.includes('Table 4 latency reduction'),
        ),
      ).toBe(true);

      // =========================================================================
      // STAGE 6: Kill exp_executor_r2 -> Reconcile one-click respawn with --resume + full Audit replay
      // =========================================================================
      const oldR2Addr = r2Row?.hcAddress as string;
      await hc.terminalKill(oldR2Addr);

      const recDry = await fetch(`${base}/api/ui/missions/icse27-rebuttal/reconcile?dry_run=true`, {
        method: 'POST',
        headers: uiHeaders,
      });
      const dryJson = (await recDry.json()) as { before: Array<{ nodeId: string; state: string }> };
      expect(dryJson.before.find((e) => e.nodeId === 'exp_executor_r2')?.state).toBe('stopped');

      const recHeal = await fetch(
        `${base}/api/ui/missions/icse27-rebuttal/reconcile?dry_run=false&respawn_stopped=true`,
        { method: 'POST', headers: uiHeaders },
      );
      const healJson = (await recHeal.json()) as {
        applied: Array<{ nodeId: string; action: string; hcAddress: string }>;
        after: Array<{ nodeId: string; state: string }>;
      };
      const resumed = healJson.applied.find((a) => a.nodeId === 'exp_executor_r2');
      expect(resumed?.action).toBe('resume');
      expect(healJson.after.find((e) => e.nodeId === 'exp_executor_r2')?.state).toBe('synced');
      const newR2Argv = hc.getTerminalArgv(resumed?.hcAddress as string);
      expect(newR2Argv).toContain('codex');
      expect(newR2Argv).toContain('--no-daemon');
      expect(newR2Argv).toContain('resume');
      expect(newR2Argv).toContain('sess-r2-01');

      // Full Audit Ledger check
      const eventsRes = await fetch(`${base}/api/ui/missions/icse27-rebuttal/events?limit=200`, {
        headers: uiHeaders,
      });
      const eventsJson = (await eventsRes.json()) as { events: Array<{ kind: string }> };
      const kinds = new Set(eventsJson.events.map((e) => e.kind));
      expect(kinds.has('mission.created')).toBe(true);
      expect(kinds.has('shared.write')).toBe(true);
      expect(kinds.has('kanban.card_updated')).toBe(true);
      expect(kinds.has('inbox.created')).toBe(true);
      expect(kinds.has('inbox.resolved')).toBe(true);
      expect(kinds.has('agents_md.updated')).toBe(true);
      expect(kinds.has('reconcile.applied')).toBe(true);
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
