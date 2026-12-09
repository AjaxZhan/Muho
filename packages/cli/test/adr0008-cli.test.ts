import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import { MockHcClient } from '@muho/hc-client';
import { CLI_EXIT_CODES, runCli } from '../src/index.ts';

async function execCli(
  argv: string[],
  options: { cwd: string; env: Record<string, string | undefined>; stdin?: string },
) {
  let out = '';
  let err = '';
  const code = await runCli(argv, {
    cwd: options.cwd,
    env: options.env,
    isTty: false,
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

describe('@muho/cli ADR-0008 commands: node archive & archive ls/show/restore/rm', () => {
  test('supports full archive lifecycle via Operator CLI and enforces Node-mode scope', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-adr8-'));
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome, hc, port: 0, enableBackgroundLoops: false });
    const info = await daemon.start(0);

    try {
      const env = { MUHO_HOME: muhoHome };
      expect(
        (await execCli(['mission', 'create', 'beta', '--name', 'Beta'], { cwd: muhoHome, env }))
          .code,
      ).toBe(CLI_EXIT_CODES.OK);
      expect(
        (
          await execCli(
            [
              'node',
              'add',
              'temp_doc',
              '-m',
              'beta',
              '--machine',
              'local',
              '--workspace',
              '/tmp',
              '--client',
              'claude',
              '--role',
              'Draft doc',
            ],
            { cwd: muhoHome, env },
          )
        ).code,
      ).toBe(CLI_EXIT_CODES.OK);
      daemon.store.patchNodeRuntime('beta', 'temp_doc', { sessionId: 'claude-sess-99' });

      // Archive via CLI with repeated `--tag` flags + `--tags` (QA Major #5 regression)
      const arc = await execCli(
        [
          'node',
          'archive',
          'temp_doc',
          '-m',
          'beta',
          '--title',
          'Proposal Doc',
          '--summary',
          'Draft complete',
          '--tag',
          'alpha',
          '--tag',
          'beta',
          '--tags',
          'doc,temp',
          '--json',
        ],
        { cwd: muhoHome, env },
      );
      expect(arc.code).toBe(CLI_EXIT_CODES.OK);
      const { archive } = JSON.parse(arc.stdout) as {
        archive: { archive_id: string; tags: string[] };
      };
      expect(archive.tags).toEqual(['doc', 'temp', 'alpha', 'beta']);

      // List & show
      const ls = await execCli(['archive', 'ls', '--all', '--q', 'Proposal', '--json'], {
        cwd: muhoHome,
        env,
      });
      expect(ls.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(ls.stdout).archives.length).toBe(1);

      const show = await execCli(['archive', 'show', archive.archive_id, '--json'], {
        cwd: muhoHome,
        env,
      });
      expect(show.code).toBe(CLI_EXIT_CODES.OK);

      // Restore natively with claude --resume claude-sess-99
      const rest = await execCli(
        ['archive', 'restore', archive.archive_id, '--node-id', 'temp_doc_v2', '--json'],
        { cwd: muhoHome, env },
      );
      expect(rest.code).toBe(CLI_EXIT_CODES.OK);
      const restData = JSON.parse(rest.stdout) as { restoreMode: string; launchedArgv: string[] };
      expect(restData.restoreMode).toBe('native');
      expect(restData.launchedArgv.slice(0, 3)).toEqual(['claude', '--resume', 'claude-sess-99']);

      // Node-mode cannot run `muho archive ls` (exit 4 forbidden)
      const nodeToken = daemon.auth.issueNodeToken('beta', 'temp_doc_v2');
      const nodeEnv = {
        MUHO_HOME: muhoHome,
        MUHO_HUB_URL: info.url,
        MUHO_MISSION: 'beta',
        MUHO_NODE: 'temp_doc_v2',
        MUHO_NODE_TOKEN: nodeToken,
      };
      const forbiddenArchiveLs = await execCli(['archive', 'ls'], { cwd: muhoHome, env: nodeEnv });
      expect(forbiddenArchiveLs.code).toBe(CLI_EXIT_CODES.FORBIDDEN);

      // Delete archive via Operator CLI
      const rmArc = await execCli(['archive', 'rm', archive.archive_id, '--json'], {
        cwd: muhoHome,
        env,
      });
      expect(rmArc.code).toBe(CLI_EXIT_CODES.OK);
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
