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

  test('persists Pure Terminal cmd and supports scoped Node-mode terminal restart, --replace, and rm', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-term-life-'));
    const workDir = mkdtempSync(join(tmpdir(), 'muho-term-work-'));
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome, hc, enableBackgroundLoops: false });

    try {
      const info = await daemon.start(0);
      const opEnv = { MUHO_HOME: muhoHome };

      await execCli(['mission', 'create', 'app', '--name', 'App'], { cwd: muhoHome, env: opEnv });
      await execCli(
        [
          'node',
          'add',
          'dispatcher',
          '-m',
          'app',
          '--machine',
          'local',
          '--workspace',
          workDir,
          '--client',
          'codex',
          '--role',
          'dispatcher',
        ],
        { cwd: muhoHome, env: opEnv },
      );
      await execCli(
        [
          'node',
          'add',
          'peer_agent',
          '-m',
          'app',
          '--machine',
          'local',
          '--workspace',
          workDir,
          '--client',
          'codex',
          '--role',
          'worker',
        ],
        { cwd: muhoHome, env: opEnv },
      );

      const dispToken = daemon.auth.issueNodeToken('app', 'dispatcher');
      const dispEnv = {
        MUHO_NODE_TOKEN: dispToken,
        MUHO_MISSION: 'app',
        MUHO_NODE: 'dispatcher',
        MUHO_HUB_URL: info.url,
      };
      const peerToken = daemon.auth.issueNodeToken('app', 'peer_agent');
      const peerEnv = {
        MUHO_NODE_TOKEN: peerToken,
        MUHO_MISSION: 'app',
        MUHO_NODE: 'peer_agent',
        MUHO_HUB_URL: info.url,
      };

      // 1) Spawn Pure Terminal with --cmd -> persisted in mission.yaml
      const spawnRes = await execCli(
        ['spawn-terminal', 'dev-stack', '--workspace', workDir, '--cmd', 'pnpm dev'],
        { cwd: workDir, env: dispEnv },
      );
      expect(spawnRes.code).toBe(CLI_EXIT_CODES.OK);
      const yamlAfterSpawn = daemon.store.readMissionYaml('app');
      const devCfg = yamlAfterSpawn.nodes.find((n) => n.id === 'dev-stack');
      expect(devCfg?.cmd).toBe('pnpm dev');
      const firstAddr = JSON.parse(spawnRes.stdout).node.hcAddress as string;

      // 2) Re-spawning same id without --replace gives actionable hint
      const dupRes = await execCli(
        ['spawn-terminal', 'dev-stack', '--workspace', workDir, '--cmd', 'pnpm dev'],
        { cwd: workDir, env: dispEnv },
      );
      expect(dupRes.code).toBe(CLI_EXIT_CODES.INVALID_ARGS);
      expect(dupRes.stderr).toContain('muho terminal restart dev-stack');
      expect(dupRes.stderr).toContain('--replace');

      // 3) Attempting `muho node archive` on Pure Terminal gives actionable hint
      const archiveRes = await execCli(['node', 'archive', 'dev-stack'], {
        cwd: workDir,
        env: dispEnv,
      });
      expect(archiveRes.code).toBe(CLI_EXIT_CODES.INVALID_ARGS);
      expect(archiveRes.stderr).toContain('muho terminal restart dev-stack');

      // 4) Unrelated peer_agent cannot restart or rm dispatcher's child terminal
      const peerRestart = await execCli(['terminal', 'restart', 'dev-stack'], {
        cwd: workDir,
        env: peerEnv,
      });
      expect(peerRestart.code).toBe(CLI_EXIT_CODES.FORBIDDEN);
      const peerRm = await execCli(['terminal', 'rm', 'dev-stack'], {
        cwd: workDir,
        env: peerEnv,
      });
      expect(peerRm.code).toBe(CLI_EXIT_CODES.FORBIDDEN);

      // 5) Even parent/dispatcher cannot use `terminal restart/rm` on an Agent node
      const agentRestart = await execCli(['terminal', 'restart', 'peer_agent'], {
        cwd: workDir,
        env: dispEnv,
      });
      expect(agentRestart.code).toBe(CLI_EXIT_CODES.FORBIDDEN);

      // 6) Direct parent restarts `dev-stack` in-place -> kills old PTY & re-runs persisted `pnpm dev`
      const runCalls: Array<{ line?: string }> = [];
      const origRun = hc.terminalRun.bind(hc);
      hc.terminalRun = async (params) => {
        runCalls.push({ line: params.line });
        return await origRun(params);
      };

      const restartRes = await execCli(['terminal', 'restart', 'dev-stack'], {
        cwd: workDir,
        env: dispEnv,
      });
      expect(restartRes.code).toBe(CLI_EXIT_CODES.OK);
      const restartJson = JSON.parse(restartRes.stdout) as { address: string; cmd: string };
      expect(restartJson.address).not.toBe(firstAddr);
      expect(restartJson.cmd).toBe('pnpm dev');
      expect(runCalls[runCalls.length - 1]?.line).toBe('pnpm dev');
      expect((await hc.terminalGet(firstAddr)).state).toBe('finished');

      // 7) `spawn-terminal --replace --cmd "pnpm dev:web"` updates cmd & restarts in-place
      const replaceRes = await execCli(
        [
          'spawn-terminal',
          'dev-stack',
          '--workspace',
          workDir,
          '--cmd',
          'pnpm dev:web',
          '--replace',
        ],
        { cwd: workDir, env: dispEnv },
      );
      expect(replaceRes.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(replaceRes.stdout).replaced).toBe(true);
      expect(daemon.store.readMissionYaml('app').nodes.find((n) => n.id === 'dev-stack')?.cmd).toBe(
        'pnpm dev:web',
      );
      expect(runCalls[runCalls.length - 1]?.line).toBe('pnpm dev:web');

      // 8) Direct parent removes Pure Terminal cleanly via `muho terminal rm`
      const rmRes = await execCli(['terminal', 'rm', 'dev-stack'], {
        cwd: workDir,
        env: dispEnv,
      });
      expect(rmRes.code).toBe(CLI_EXIT_CODES.OK);
      expect(daemon.store.readMissionYaml('app').nodes.some((n) => n.id === 'dev-stack')).toBe(
        false,
      );
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
