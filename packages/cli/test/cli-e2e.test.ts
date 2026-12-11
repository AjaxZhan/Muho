import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import { MockHcClient } from '@muho/hc-client';
import { CLI_EXIT_CODES, runCli } from '../src/index.ts';

async function execCli(
  argv: string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    stdin?: string;
    isTty?: boolean;
  },
) {
  let out = '';
  let err = '';
  const code = await runCli(argv, {
    cwd: options.cwd,
    env: options.env,
    isTty: options.isTty ?? false,
    readStdin: async () => options.stdin ?? '',
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  });
  return { code, stdout: out, stderr: err };
}

describe('@muho/cli end-to-end Group A & Group B', () => {
  test('supports Operator Group A workflow, cwd Mission auto-inference, and Node Group B boundary', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-e2e-'));
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);

    try {
      const opEnv = { MUHO_HOME: muhoHome };

      // 1) Group A: create mission, add nodes, reconcile --apply
      const created = await execCli(
        ['mission', 'create', 'icse27', '--name', 'ICSE 2027', '--bg', '-'],
        { cwd: muhoHome, env: opEnv, stdin: 'Rebuttal background via stdin' },
      );
      expect(created.code).toBe(CLI_EXIT_CODES.OK);

      // Run inside mission root_path WITHOUT `-m` flag -> automatic Mission ID inference!
      const missionRoot = join(muhoHome, 'missions', 'icse27');
      const addWriter = await execCli(
        [
          'node',
          'add',
          'writer',
          '--machine',
          'local',
          '--workspace',
          '/tmp',
          '--client',
          'codex',
          '--role',
          'writer',
        ],
        { cwd: missionRoot, env: opEnv },
      );
      expect(addWriter.code).toBe(CLI_EXIT_CODES.OK);

      const addExp = await execCli(
        [
          'node',
          'add',
          'exp_manager',
          '--machine',
          'local',
          '--workspace',
          '/tmp',
          '--client',
          'codex',
          '--role',
          'exp-lead',
        ],
        { cwd: missionRoot, env: opEnv },
      );
      expect(addExp.code).toBe(CLI_EXIT_CODES.OK);

      const rec = await execCli(['reconcile', '--apply'], { cwd: missionRoot, env: opEnv });
      expect(rec.code).toBe(CLI_EXIT_CODES.OK);
      const recJson = JSON.parse(rec.stdout) as { applied: Array<{ nodeId: string }> };
      expect(recJson.applied.map((a) => a.nodeId)).toEqual(['writer', 'exp_manager']);

      // 2) Node mode: Group A commands MUST return exit code 4 (FORBIDDEN)
      const expToken = daemon.auth.issueNodeToken('icse27', 'exp_manager');
      const nodeEnv = {
        MUHO_NODE_TOKEN: expToken,
        MUHO_MISSION: 'icse27',
        MUHO_NODE: 'exp_manager',
        MUHO_HUB_URL: info.url,
      };

      const forbidden = await execCli(['reconcile', '--apply'], { cwd: '/tmp', env: nodeEnv });
      expect(forbidden.code).toBe(CLI_EXIT_CODES.FORBIDDEN);
      expect(JSON.parse(forbidden.stderr).error.kind).toBe('forbidden');

      // 3) Node mode Group B: context, delegate, spawn-terminal, kanban upsert + conflict (exit 5), shared write/read, ask-human, send
      const ctxRes = await execCli(['context'], { cwd: '/tmp', env: nodeEnv, isTty: true });
      expect(ctxRes.code).toBe(CLI_EXIT_CODES.OK);
      expect(ctxRes.stdout).toContain('[muho_state: mission=icse27 node=exp_manager');

      const delRes = await execCli(
        [
          'delegate',
          'exp_r2',
          '--machine',
          'local',
          '--workspace',
          '/tmp',
          '--role',
          'R2 ablation',
          '--task',
          '-',
        ],
        { cwd: '/tmp', env: nodeEnv, stdin: 'Run R2 ablation and report back' },
      );
      expect(delRes.code).toBe(CLI_EXIT_CODES.OK);

      const pureRes = await execCli(
        ['spawn-terminal', 'exp_runner', '--inherit-workspace', '--cmd', 'echo train'],
        { cwd: '/tmp', env: nodeEnv },
      );
      expect(pureRes.code).toBe(CLI_EXIT_CODES.OK);

      const kb1 = await execCli(
        [
          'kanban',
          'upsert',
          'KB-01',
          '--title',
          'R2 ablation',
          '--status',
          'running',
          '--priority',
          'P0',
          '--artifact',
          'shared/r2.md',
        ],
        { cwd: '/tmp', env: nodeEnv },
      );
      expect(kb1.code).toBe(CLI_EXIT_CODES.OK);

      const kbConflict = await execCli(
        ['kanban', 'upsert', 'KB-01', '--status', 'done', '--version', '99'],
        { cwd: '/tmp', env: nodeEnv },
      );
      expect(kbConflict.code).toBe(CLI_EXIT_CODES.CONFLICT);

      const sw = await execCli(['shared', 'write', 'r2_results.md', '-'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: 'Accuracy +3.4%\nLatency -12ms',
      });
      expect(sw.code).toBe(CLI_EXIT_CODES.OK);

      const sr = await execCli(['shared', 'read', 'r2_results.md'], { cwd: '/tmp', env: nodeEnv });
      expect(sr.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(sr.stdout).text).toContain('Accuracy +3.4%');

      const ask = await execCli(
        [
          'ask-human',
          '--title',
          'OOM on batch=64',
          '--question',
          'Use batch=32?',
          '--option',
          'Yes, batch=32',
          '--option',
          'Use grad accum',
        ],
        { cwd: '/tmp', env: nodeEnv },
      );
      expect(ask.code).toBe(CLI_EXIT_CODES.OK);
      const inboxId = (JSON.parse(ask.stdout) as { item: { id: string } }).item.id;

      // Operator resolves inbox item via Group A CLI (no `-m` needed inside missionRoot!)
      const resInbox = await execCli(['inbox', 'resolve', inboxId, 'Approved batch=32'], {
        cwd: missionRoot,
        env: opEnv,
      });
      expect(resInbox.code).toBe(CLI_EXIT_CODES.OK);

      // Node sends horizontal message to writer via stdin `-`
      const sendRes = await execCli(['send', 'writer', '-'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: 'R2 results verified in shared/r2_results.md',
      });
      expect(sendRes.code).toBe(CLI_EXIT_CODES.OK);

      // Local Codex PreToolUse hook blocks mutating `hc send` (exit 4) and allows `hc ls` (exit 0)
      // and emits strict Codex hook schema JSON (`additionalProperties: false`: no `ok` / `allowed`).
      const hookSessionStart = await execCli(['_hook', 'session-start'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: JSON.stringify({
          hook_event_name: 'SessionStart',
          session_id: 'sess-e2e-codex',
          transcript_path: '/tmp/codex-e2e.jsonl',
        }),
      });
      expect(hookSessionStart.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(hookSessionStart.stdout)).toEqual({});

      const hookBlock = await execCli(['_hook', 'pre-tool-use'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: JSON.stringify({ command: 'hc send t1 "bypass"' }),
      });
      expect(hookBlock.code).toBe(CLI_EXIT_CODES.FORBIDDEN);
      expect(hookBlock.stdout.trim()).toBe('');
      expect(hookBlock.stderr).toContain('muho send');

      const hookExecCmdBlock = await execCli(['_hook', 'pre-tool-use'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'exec_command',
          tool_input: { cmd: 'hc kill t2' },
        }),
      });
      expect(hookExecCmdBlock.code).toBe(CLI_EXIT_CODES.FORBIDDEN);
      expect(hookExecCmdBlock.stdout.trim()).toBe('');
      expect(hookExecCmdBlock.stderr).toContain('hc kill');

      const hookAllow = await execCli(['_hook', 'pre-tool-use'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'exec_command',
          tool_input: { cmd: 'hc ls --json' },
        }),
      });
      expect(hookAllow.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(hookAllow.stdout)).toEqual({});

      const hookStop = await execCli(['_hook', 'stop'], {
        cwd: '/tmp',
        env: nodeEnv,
        stdin: JSON.stringify({ hook_event_name: 'Stop' }),
      });
      expect(hookStop.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(hookStop.stdout)).toEqual({});
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
