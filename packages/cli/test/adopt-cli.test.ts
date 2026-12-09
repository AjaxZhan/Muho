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
    isTty?: boolean;
  },
) {
  let out = '';
  let err = '';
  const code = await runCli(argv, {
    cwd: options.cwd,
    env: options.env,
    isTty: options.isTty ?? false,
    readStdin: async () => '',
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  });
  return { code, stdout: out, stderr: err };
}

describe('@muho/cli hc ls, node adopt, and terminal read', () => {
  test('lists unmanaged hc terminals, adopts them into a mission, and reads terminal output', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-adopt-'));
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);

    try {
      const term = await hc.terminalRun({
        cwd: '/work/demo/backend',
        argv: ['uvicorn', 'main:app'],
        labels: {
          'herdr.space': 'sp_demo',
          'herdr.tab': 'tb_demo_be',
          where: 'demo / backend',
        },
      });
      hc.setScreen(term.address, 'INFO: Started reloader process [12345]\nINFO: Uvicorn running');

      const opEnv = { MUHO_HOME: muhoHome };
      const createRes = await execCli(['mission', 'create', 'demo', '--name', 'Demo'], {
        cwd: muhoHome,
        env: opEnv,
      });
      expect(createRes.code).toBe(CLI_EXIT_CODES.OK);

      // 1) muho hc ls --unmanaged
      const lsRes = await execCli(['hc', 'ls', '--space', 'demo', '--unmanaged'], {
        cwd: muhoHome,
        env: opEnv,
      });
      expect(lsRes.code).toBe(CLI_EXIT_CODES.OK);
      const lsJson = JSON.parse(lsRes.stdout) as { terminals: Array<{ address: string }> };
      expect(lsJson.terminals.map((t) => t.address)).toEqual([term.address]);

      // 2) muho node adopt <addr> <node_id>
      const adoptRes = await execCli(
        ['node', 'adopt', term.address, 'backend_api', '-m', 'demo', '--desc', 'Live uvicorn'],
        { cwd: muhoHome, env: opEnv },
      );
      expect(adoptRes.code).toBe(CLI_EXIT_CODES.OK);

      // 3) Operator muho terminal read backend_api
      const opRead = await execCli(
        ['terminal', 'read', 'backend_api', '-m', 'demo', '--lines', '40'],
        {
          cwd: muhoHome,
          env: opEnv,
        },
      );
      expect(opRead.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(opRead.stdout).text).toContain('Started reloader process');

      // 4) Managed Node mode muho terminal read backend_api
      const nodeToken = daemon.auth.issueNodeToken('demo', 'backend_api');
      const nodeRead = await execCli(['terminal', 'read', 'backend_api', '--lines', '40'], {
        cwd: muhoHome,
        env: {
          MUHO_NODE_TOKEN: nodeToken,
          MUHO_MISSION: 'demo',
          MUHO_NODE: 'backend_api',
          MUHO_HUB_URL: info.url,
        },
      });
      expect(nodeRead.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(nodeRead.stdout).text).toContain('Started reloader process');
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
