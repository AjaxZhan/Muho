import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuhoDaemon } from '@muho/core';
import { MockHcClient } from '@muho/hc-client';
import { liveAgent } from '../../core/test/requirement-fixture.ts';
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

describe('@muho/cli ADR-0007 commands: models, mission edit/rm, extended kanban upsert', () => {
  test('supports models ls/add/rm, mission edit/rm, and kanban scheduling fields + cycle error', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-cli-adr7-'));
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome, hc, port: 0, enableBackgroundLoops: false });
    await daemon.start(0);

    try {
      const env = { MUHO_HOME: muhoHome };

      // Global models CLI
      const addModel = await execCli(
        [
          'models',
          'add',
          'agy-high',
          '--client',
          'agy',
          '--model',
          'gemini-4-neon',
          '--effort',
          'high',
          '--desc',
          '大型架构重构与疑难排障',
        ],
        { cwd: muhoHome, env },
      );
      expect(addModel.code).toBe(CLI_EXIT_CODES.OK);

      const listModels = await execCli(['models', 'ls', '--json'], { cwd: muhoHome, env });
      expect(listModels.code).toBe(CLI_EXIT_CODES.OK);
      const parsedModels = JSON.parse(listModels.stdout) as { models: Array<{ id: string }> };
      expect(parsedModels.models.some((m) => m.id === 'agy-high')).toBe(true);

      const rmModel = await execCli(['models', 'rm', 'agy-high'], { cwd: muhoHome, env });
      expect(rmModel.code).toBe(CLI_EXIT_CODES.OK);

      // Mission create + edit (template + scheduler + recovery)
      expect(
        (await execCli(['mission', 'create', 'alpha', '--name', 'Alpha'], { cwd: muhoHome, env }))
          .code,
      ).toBe(CLI_EXIT_CODES.OK);
      const createdResearch = await execCli(
        ['mission', 'create', 'paper-1', '--name', 'ICSE 2027 论文修订', '--template', 'research', '--json'],
        { cwd: muhoHome, env },
      );
      expect(createdResearch.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(createdResearch.stdout).mission).toMatchObject({
        id: 'paper-1',
        name: 'ICSE 2027 论文修订',
        template: 'research',
      });
      const badTemplate = await execCli(
        ['mission', 'create', 'bad-tpl', '--template', 'unknown'],
        { cwd: muhoHome, env },
      );
      expect(badTemplate.code).toBe(CLI_EXIT_CODES.INVALID_ARGS);
      for (const args of [
        ['mission', 'create', 'missing', '--template'],
        ['mission', 'edit', 'paper-1', '--template'],
        ['mission', 'create', '--from-file', 'fixture.yaml', '--template', 'research'],
      ]) {
        expect((await execCli(args, { cwd: muhoHome, env })).code).toBe(CLI_EXIT_CODES.INVALID_ARGS);
      }
      const editTemplate = await execCli(
        ['mission', 'edit', 'paper-1', '--template', 'general', '--json'],
        { cwd: muhoHome, env },
      );
      expect(editTemplate.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(editTemplate.stdout).mission.template).toBe('general');
      const missionHelp = await execCli(['mission', '--help'], { cwd: muhoHome, env });
      expect(missionHelp.code).toBe(CLI_EXIT_CODES.OK);
      expect(missionHelp.stdout).toContain('--template general|research');
      // Remove paper-1 before archive checks so list assertions stay clean
      expect((await execCli(['mission', 'rm', 'paper-1'], { cwd: muhoHome, env })).code).toBe(
        CLI_EXIT_CODES.OK,
      );

      const options = { cwd: muhoHome, env };
      expect((await execCli(['mission', 'archive', 'alpha'], options)).code).toBe(CLI_EXIT_CODES.OK);
      const hidden = await execCli(['mission', 'ls', '--json'], options);
      expect(JSON.parse(hidden.stdout).missions).toEqual([]);
      const archived = await execCli(['mission', 'ls', '--archived', '--json'], options);
      expect(JSON.parse(archived.stdout).missions).toEqual([
        { id: 'alpha', name: 'Alpha', nodeCount: 0, archivedAt: expect.any(Number) },
      ]);
      expect((await execCli(['mission', 'restore', 'alpha'], options)).code).toBe(CLI_EXIT_CODES.OK);

      const editRes = await execCli(
        [
          'mission',
          'edit',
          'alpha',
          '--name',
          'Alpha v2',
          '--scheduler-enabled',
          'true',
          '--max-concurrent',
          '4',
          '--recovery-auto-resume',
          'true',
          '--max-resume-attempts',
          '5',
          '--json',
        ],
        { cwd: muhoHome, env },
      );
      expect(editRes.code).toBe(CLI_EXIT_CODES.OK);
      const edited = JSON.parse(editRes.stdout) as {
        mission: {
          name: string;
          scheduler: { enabled: boolean; max_concurrent_nodes: number };
          recovery: { auto_resume: boolean; max_attempts: number };
        };
      };
      expect(edited.mission.name).toBe('Alpha v2');
      expect(edited.mission.scheduler.enabled).toBe(true);
      expect(edited.mission.scheduler.max_concurrent_nodes).toBe(4);
      expect(edited.mission.recovery.auto_resume).toBe(true);
      expect(edited.mission.recovery.max_attempts).toBe(5);

      // Extended kanban upsert
      const kb1 = await execCli(
        [
          'kanban',
          'upsert',
          'KB-01',
          '-m',
          'alpha',
          '--title',
          'Build scheduler',
          '--status',
          'todo',
          '--complexity',
          'high',
          '--t-machine',
          'local',
          '--t-workspace',
          '/tmp',
          '--acceptance-type',
          'review_agent',
          '--acceptance-criteria',
          'All tests pass',
          '--lifecycle',
          'ephemeral',
          '--json',
        ],
        { cwd: muhoHome, env },
      );
      expect(kb1.code).toBe(CLI_EXIT_CODES.OK);
      const kb1Data = JSON.parse(kb1.stdout) as {
        card: { complexity: string; acceptance_type: string; lifecycle: string };
      };
      expect(kb1Data.card.complexity).toBe('high');
      expect(kb1Data.card.acceptance_type).toBe('review_agent');
      expect(kb1Data.card.lifecycle).toBe('ephemeral');

      const reviewer = await liveAgent(daemon, hc, 'alpha', 'auditor');
      const revision = daemon.kanban.requirements.get('alpha', 'KB-01').revision;
      const kanban = (action: string, args: string[], node = false) =>
        execCli(['kanban', action, 'KB-01', '--revision', revision, ...args], {
          cwd: muhoHome,
          env: {
            ...env,
            MUHO_MISSION: 'alpha',
            ...(node
              ? {
                  MUHO_NODE: 'auditor',
                  MUHO_NODE_TOKEN: daemon.auth.issueNodeToken('alpha', 'auditor'),
                }
              : {}),
          },
        });
      const requested = await kanban('request', ['--reviewer', 'auditor']);
      expect(requested.code).toBe(CLI_EXIT_CODES.OK);
      const { request } = JSON.parse(requested.stdout).requirement;
      reviewer.status = { state: 'idle' };
      await daemon.delivery.flushTarget('alpha', 'auditor');
      const reviewed = await kanban(
        'review',
        [
          '--request',
          request,
          '--verdict',
          'approved',
          '--scope',
          'Only alpha',
          '--evidence',
          'Reproduced',
          '--acceptance',
          'Run tests',
        ],
        true,
      );
      expect(reviewed.code).toBe(CLI_EXIT_CODES.OK);
      expect((await kanban('authorize', ['--request', request], true)).code).toBe(
        CLI_EXIT_CODES.FORBIDDEN,
      );
      expect((await kanban('authorize', ['--request', request])).code).toBe(CLI_EXIT_CODES.OK);
      expect((await kanban('withdraw', [])).code).toBe(CLI_EXIT_CODES.OK);

      // Calling `kanban upsert` with no card_id/title or with --help must NOT silently create a card
      const emptyUpsert = await execCli(['kanban', 'upsert', '-m', 'alpha'], {
        cwd: muhoHome,
        env,
      });
      expect(emptyUpsert.code).toBe(CLI_EXIT_CODES.INVALID_ARGS);
      const helpUpsert = await execCli(['kanban', 'upsert', '--help'], { cwd: muhoHome, env });
      expect(helpUpsert.code).toBe(CLI_EXIT_CODES.OK);
      expect(helpUpsert.stdout).toContain('kanban');
      const lsAfter = await execCli(['kanban', 'ls', '-m', 'alpha', '--json'], {
        cwd: muhoHome,
        env,
      });
      expect(JSON.parse(lsAfter.stdout).cards).toHaveLength(1);

      // Mission rm
      const rmMission = await execCli(['mission', 'rm', 'alpha', '--json'], { cwd: muhoHome, env });
      expect(rmMission.code).toBe(CLI_EXIT_CODES.OK);
      expect(JSON.parse(rmMission.stdout).deleted).toBe('alpha');
    } finally {
      await daemon.stop();
      rmSync(muhoHome, { recursive: true, force: true });
    }
  });
});
