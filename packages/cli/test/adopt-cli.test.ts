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
    stdin?: string;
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

  test('supports Herdr space/tag discovery, --plan batch topology adopt, --as node bridging, --space/--tag batch adopt, and node edit', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-herdr-adopt-'));
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);

    try {
      const tLead = await hc.terminalRun({
        cwd: '/Users/dev/agent-workspace',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_muho',
          'herdr.tab': 'tb_1',
          where: 'muho / 实现设备增删管理与详情页 | muho',
        },
      });
      tLead.status = { app: 'codex', state: 'idle' };
      tLead.title = '实现设备增删管理与详情页 | muho';
      tLead.foreground = {
        name: 'codex',
        argv: ['codex', '--yolo'],
        cwd: '/Users/dev/tools/muho',
        pid: 1001,
      };

      const tGlossary = await hc.terminalRun({
        cwd: '/Users/dev/tools/muho',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_muho',
          'herdr.tab': 'tb_2',
          where: 'muho / 开发AI编程术语即时解释工具 | muho',
        },
      });
      tGlossary.status = { app: 'codex', state: 'idle' };
      tGlossary.title = '开发AI编程术语即时解释工具 | muho';
      tGlossary.foreground = {
        name: 'codex',
        argv: ['codex', '--yolo'],
        cwd: '/Users/dev/tools/muho',
        pid: 1002,
      };

      const tBun = await hc.terminalRun({
        cwd: '/Users/dev/tools/muho',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_muho',
          'herdr.tab': 'tb_3',
          where: 'muho / Bun',
        },
      });
      tBun.status = null;
      tBun.title = 'bun run dev:desktop';
      tBun.foreground = {
        name: 'bun',
        argv: ['bun', 'run', 'dev:desktop'],
        cwd: '/Users/dev/tools/muho',
        pid: 1003,
      };

      const tExtra = await hc.terminalRun({
        cwd: '/Users/dev/tools/muho',
        argv: ['/bin/zsh', '-l'],
        labels: {
          'herdr.space': 'sp_extra',
          'herdr.tab': 'tb_4',
          where: 'extra / preview-server',
        },
      });
      tExtra.status = null;

      const opEnv = { MUHO_HOME: muhoHome };
      expect(
        (
          await execCli(['mission', 'create', 'muho-dev', '--name', 'Muho Dev'], {
            cwd: muhoHome,
            env: opEnv,
          })
        ).code,
      ).toBe(CLI_EXIT_CODES.OK);

      // 1) `muho hc ls --space muho --tag 术语 --unmanaged` (TTY text shows agent=codex & effectiveCwd)
      const ttyLs = await execCli(['hc', 'ls', '--space', 'muho', '--tag', '术语', '--unmanaged'], {
        cwd: muhoHome,
        env: opEnv,
        isTty: true,
      });
      expect(ttyLs.code).toBe(CLI_EXIT_CODES.OK);
      expect(ttyLs.stdout).toContain(tGlossary.address);
      expect(ttyLs.stdout).toContain('agent=codex');
      expect(ttyLs.stdout).toContain('cwd=/Users/dev/tools/muho');

      // 2) Atomic topology adopt via `--plan - --bootstrap` (with child before parent)
      const planJson = JSON.stringify([
        { address: tBun.address, node_id: 'dev_server', parent: 'glossary_dev', desc: 'Bun dev' },
        {
          address: tGlossary.address,
          node_id: 'glossary_dev',
          parent: 'device_mgr',
          role: '术语工具开发',
        },
        {
          address: tLead.address,
          node_id: 'device_mgr',
          role: '设备管理负责人',
          node_role: 'dispatcher',
        },
      ]);
      const planRes = await execCli(
        ['node', 'adopt', '-m', 'muho-dev', '--plan', '-', '--bootstrap'],
        { cwd: muhoHome, env: opEnv, stdin: planJson },
      );
      expect(planRes.code).toBe(CLI_EXIT_CODES.OK);
      const planData = JSON.parse(planRes.stdout) as {
        adopted: Array<{ id: string; parentId: string | null; client: string | null }>;
        bootstrapped: string[];
      };
      expect(planData.adopted.map((n) => n.id)).toEqual([
        'device_mgr',
        'glossary_dev',
        'dev_server',
      ]);
      expect(planData.bootstrapped).toEqual(['device_mgr', 'glossary_dev']);

      // 3) Adopted live agent uses `--as muho-dev/glossary_dev` in strict Node mode without restarting
      const ctxRes = await execCli(['--as', 'muho-dev/glossary_dev', 'context'], {
        cwd: muhoHome,
        env: opEnv,
      });
      expect(ctxRes.code).toBe(CLI_EXIT_CODES.OK);
      const ctxJson = JSON.parse(ctxRes.stdout) as {
        self: { id: string; parent: string | null; agent: { client: string; role: string } | null };
      };
      expect(ctxJson.self.id).toBe('glossary_dev');
      expect(ctxJson.self.parent).toBe('device_mgr');
      expect(ctxJson.self.agent?.client).toBe('codex');
      expect(ctxJson.self.agent?.role).toBe('术语工具开发');

      // `--as` enforces Node-mode boundary (Operator-only `status` is forbidden)
      const forbiddenOp = await execCli(['--as', 'muho-dev/glossary_dev', 'status'], {
        cwd: muhoHome,
        env: opEnv,
      });
      expect(forbiddenOp.code).toBe(CLI_EXIT_CODES.FORBIDDEN);

      // Existing managed node with MUHO_NODE_TOKEN cannot abuse `--as` to impersonate another node
      const managedToken = daemon.auth.issueNodeToken('muho-dev', 'glossary_dev');
      const impersonateRes = await execCli(['--as', 'muho-dev/device_mgr', 'context'], {
        cwd: muhoHome,
        env: {
          MUHO_HOME: muhoHome,
          MUHO_NODE_TOKEN: managedToken,
          MUHO_MISSION: 'muho-dev',
          MUHO_NODE: 'glossary_dev',
          MUHO_HUB_URL: info.url,
        },
      });
      expect(impersonateRes.code).toBe(CLI_EXIT_CODES.FORBIDDEN);

      // 4) Batch adopt by `--space` + `--tag`
      const spaceAdopt = await execCli(
        [
          'node',
          'adopt',
          '--space',
          'extra',
          '--tag',
          'preview',
          '-m',
          'muho-dev',
          '--parent',
          'device_mgr',
          '--node-id',
          'preview_srv',
        ],
        { cwd: muhoHome, env: opEnv },
      );
      expect(spaceAdopt.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(spaceAdopt.stdout).adopted[0].id).toBe('preview_srv');

      // 5) `muho node edit` reparents an adopted node cleanly without killing it
      const editRes = await execCli(
        ['node', 'edit', 'dev_server', '-m', 'muho-dev', '--parent', 'device_mgr'],
        { cwd: muhoHome, env: opEnv },
      );
      expect(editRes.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(editRes.stdout).node.parentId).toBe('device_mgr');
      expect((await hc.terminalGet(tBun.address)).labels['muho.parent']).toBe('device_mgr');
      expect((await hc.terminalGet(tBun.address)).labels['herdr.space']).toBe('sp_muho');
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
