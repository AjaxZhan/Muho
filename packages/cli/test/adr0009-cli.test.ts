import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import { MockHcClient } from '@muho/hc-client';
import { type CliIo, runCli } from '../src/runner.ts';

const cleanupDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTestIo(options: {
  cwd: string;
  env: Record<string, string | undefined>;
  isTty?: boolean;
}) {
  let out = '';
  let err = '';
  const io: CliIo = {
    cwd: options.cwd,
    env: options.env,
    isTty: options.isTty ?? false,
    readStdin: async () => '',
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  };
  return { io, getStdout: () => out, getStderr: () => err };
}

describe('@muho/cli ADR-0009 commands: machine ls & skill ls/add/sync/rm', () => {
  it('supports Operator machine/skill lifecycle and blocks Managed Node mode with exit code 4', async () => {
    const muhoHome = makeTmp('muho-cli-adr0009-');
    const localHome = makeTmp('muho-cli-local-home-');
    const sampleSkillDir = makeTmp('muho-sample-local-skill-');
    writeFileSync(
      join(sampleSkillDir, 'SKILL.md'),
      '---\nname: sample-skill\ndescription: A sample local skill\n---\n# Sample\n',
    );

    const hc = new MockHcClient({
      machines: [{ name: 'local', state: 'connected' }],
    });

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      localHomeDir: localHome,
    });
    const info = await daemon.start(0);

    try {
      const opEnv = { MUHO_HOME: muhoHome, MUHO_HUB_URL: info.url };

      // 1. muho machine ls
      const mLs = createTestIo({ cwd: muhoHome, env: opEnv });
      const mCode = await runCli(['machine', 'ls', '--json'], mLs.io);
      expect(mCode).toBe(0);
      const mJson = JSON.parse(mLs.getStdout()) as { machines: Array<{ name: string }> };
      expect(mJson.machines.some((m) => m.name === 'local')).toBe(true);

      // 2. muho skill add <local-path>
      const sAdd = createTestIo({ cwd: muhoHome, env: opEnv });
      const addCode = await runCli(['skill', 'add', sampleSkillDir, '--json'], sAdd.io);
      expect(addCode).toBe(0);
      const addJson = JSON.parse(sAdd.getStdout()) as { skill: { id: string } };
      expect(addJson.skill.id).toBe('sample-skill');
      expect(existsSync(join(muhoHome, 'skills', 'sample-skill', 'SKILL.md'))).toBe(true);
      // Original directory untouched
      expect(existsSync(join(sampleSkillDir, 'SKILL.md'))).toBe(true);

      // 3. muho skill ls
      const sLs = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['skill', 'ls', '--json'], sLs.io)).toBe(0);
      const lsJson = JSON.parse(sLs.getStdout()) as { skills: Array<{ id: string }> };
      expect(lsJson.skills.map((s) => s.id)).toContain('sample-skill');

      // 4. muho skill sync
      const sSync = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['skill', 'sync', '--machine', 'local', '--json'], sSync.io)).toBe(0);

      // 5. muho skill rm
      const sRm = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['skill', 'rm', 'sample-skill', '--json'], sRm.io)).toBe(0);
      expect(existsSync(join(muhoHome, 'skills', 'sample-skill'))).toBe(false);

      // 6. Managed Node mode is forbidden (exit code 4) from `machine` & `skill`
      const nodeToken = daemon.auth.issueNodeToken('m1', 'worker');
      const nodeEnv = {
        MUHO_HOME: muhoHome,
        MUHO_HUB_URL: info.url,
        MUHO_NODE_TOKEN: nodeToken,
        MUHO_MISSION: 'm1',
        MUHO_NODE: 'worker',
      };
      const nodeMachine = createTestIo({ cwd: muhoHome, env: nodeEnv });
      expect(await runCli(['machine', 'ls'], nodeMachine.io)).toBe(4);
      const nodeSkill = createTestIo({ cwd: muhoHome, env: nodeEnv });
      expect(await runCli(['skill', 'ls'], nodeSkill.io)).toBe(4);

      // 7. Subcommand --help works in Operator mode and hides Operator usage in Managed Node mode
      const helpSkill = createTestIo({ cwd: muhoHome, env: opEnv, isTty: true });
      expect(await runCli(['skill', '--help'], helpSkill.io)).toBe(0);
      expect(helpSkill.getStdout()).toContain('muho skill add');

      const nodeHelpSkill = createTestIo({ cwd: muhoHome, env: nodeEnv, isTty: true });
      expect(await runCli(['skill', '--help'], nodeHelpSkill.io)).toBe(0);
      expect(nodeHelpSkill.getStdout()).not.toContain('muho skill add');
      expect(nodeHelpSkill.getStdout()).toContain('Managed Node CLI');

      // 8. Operator machine add / rename / info / rm CLI commands
      const mAdd = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(
        await runCli(
          ['machine', 'add', 'user@10.0.0.8', '--name', 'gpu8', '--no-sync', '--json'],
          mAdd.io,
        ),
      ).toBe(0);
      expect(JSON.parse(mAdd.getStdout()).machine.name).toBe('gpu8');

      const mRename = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['machine', 'rename', 'gpu8', 'gpu8-h100', '--json'], mRename.io)).toBe(
        0,
      );
      expect(JSON.parse(mRename.getStdout()).machine.name).toBe('gpu8-h100');

      const mInfo = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['machine', 'info', 'gpu8-h100', '--json'], mInfo.io)).toBe(0);
      expect(JSON.parse(mInfo.getStdout()).telemetry.machine).toBe('gpu8-h100');

      const mRm = createTestIo({ cwd: muhoHome, env: opEnv });
      expect(await runCli(['machine', 'rm', 'gpu8-h100', '--json'], mRm.io)).toBe(0);
      expect(JSON.parse(mRm.getStdout()).removed).toBe('gpu8-h100');

      const helpMachine = createTestIo({ cwd: muhoHome, env: opEnv, isTty: true });
      expect(await runCli(['machine', '--help'], helpMachine.io)).toBe(0);
      expect(helpMachine.getStdout()).toContain('muho machine add');
    } finally {
      await daemon.stop();
    }
  });
});
