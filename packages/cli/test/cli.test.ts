import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inferMissionFromCwd, parseArgv, resolveCliContext, runCli } from '../src/index.ts';

function captureCli(argv: string[], env: Record<string, string | undefined> = {}) {
  let out = '';
  let err = '';
  return runCli(argv, {
    cwd: '/tmp',
    env,
    isTty: true,
    readStdin: async () => '',
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  }).then((code) => ({ code, out, err }));
}

describe('@muho/cli context resolution', () => {
  test('selects node mode when MUHO_NODE_TOKEN is present and prioritizes MUHO_HUB_SOCK', () => {
    const ctx = resolveCliContext({
      cwd: '/tmp',
      env: {
        MUHO_NODE_TOKEN: 'node-tok',
        MUHO_MISSION: 'icse27-rebuttal',
        MUHO_NODE: 'exp_executor_r2',
        MUHO_HUB_SOCK: '/tmp/muho/hub.sock',
        MUHO_HUB_URL: 'http://127.0.0.1:13721',
      },
    });
    expect(ctx.mode).toBe('node');
    expect(ctx.missionId).toBe('icse27-rebuttal');
    expect(ctx.nodeId).toBe('exp_executor_r2');
    expect(ctx.transport).toEqual({ kind: 'unix', socketPath: '/tmp/muho/hub.sock' });
  });

  test('infers mission ID automatically when Meta Agent runs inside Mission root_path', () => {
    const root = mkdtempSync(join(tmpdir(), 'muho-cli-test-'));
    try {
      const subDir = join(root, 'shared', 'reviews');
      mkdirSync(subDir, { recursive: true });
      writeFileSync(
        join(root, 'mission.yaml'),
        `version: 1\nmission:\n  id: icse27-rebuttal\n  name: ICSE\nnodes: []\n`,
        'utf8',
      );

      expect(inferMissionFromCwd(subDir)).toBe('icse27-rebuttal');

      const ctx = resolveCliContext({
        cwd: subDir,
        env: {},
        daemonInfo: { url: 'http://127.0.0.1:3721', token: 'local-op-tok' },
      });
      expect(ctx.mode).toBe('operator');
      expect(ctx.missionId).toBe('icse27-rebuttal');
      expect(ctx.transport).toEqual({ kind: 'http', url: 'http://127.0.0.1:3721' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('parses --lines and --web-dist as value flags', () => {
    const parsed = parseArgv(['terminal', 'read', 'dev-stack', '--lines', '120']);
    expect(parsed.positionals).toEqual(['terminal', 'read', 'dev-stack']);
    expect(parsed.flags.lines).toBe('120');

    const serveParsed = parseArgv(['serve', '--web-dist', '/tmp/dist']);
    expect(serveParsed.flags['web-dist']).toBe('/tmp/dist');
  });

  test('renders mode-aware root help (hiding Group A in Node mode) and dedicated subcommand --help', async () => {
    const nodeHelp = await captureCli(['--help'], {
      MUHO_NODE_TOKEN: 'tok',
      MUHO_MISSION: 'spaceg-dev',
      MUHO_NODE: 'dispatcher',
    });
    expect(nodeHelp.code).toBe(0);
    expect(nodeHelp.out).toContain('Managed Node CLI (mission=spaceg-dev, node=dispatcher)');
    expect(nodeHelp.out).toContain('muho context');
    expect(nodeHelp.out).toContain('context --delivery');
    const deliveryHelp = await captureCli(['context', '--help'], { MUHO_NODE_TOKEN: 'tok' });
    expect(deliveryHelp.out).toContain('--delivery <message_id>');
    expect((await captureCli(['context', '--help'])).out).not.toContain('--delivery');
    expect((await captureCli(['context', '--delivery', 'M-42'])).code).toBe(4);
    expect((await captureCli(['context', '--delivery'], { MUHO_NODE_TOKEN: 'tok' })).code).toBe(2);
    expect(nodeHelp.out).toContain('muho terminal read');
    expect(nodeHelp.out).toContain('muho node archive');
    expect(nodeHelp.out).not.toContain('Group A (Operator Mode)');
    expect(nodeHelp.out).not.toContain('muho serve');

    const opHelp = await captureCli(['--help'], {});
    expect(opHelp.code).toBe(0);
    expect(opHelp.out).toContain('Group A (Operator Mode)');
    expect(opHelp.out).toContain('Group B (Operator & Managed Node)');
    expect(opHelp.out).toContain('muho models ls');

    const upsertHelp = await captureCli(['kanban', 'upsert', '--help'], {
      MUHO_NODE_TOKEN: 'tok',
    });
    expect(upsertHelp.code).toBe(0);
    expect(upsertHelp.out).toContain('--priority P0|P1|P2');
    expect(upsertHelp.out).toContain('dispatcher_quick|review_agent|ask_human');
    expect(upsertHelp.out).not.toContain('review_node');

    const spawnHelp = await captureCli(['spawn-terminal', '--help'], { MUHO_NODE_TOKEN: 'tok' });
    expect(spawnHelp.code).toBe(0);
    expect(spawnHelp.out).toContain('--workspace <path>');
    expect(spawnHelp.out).toContain('--inherit-workspace');

    const delegateHelp = await captureCli(['delegate', '--help'], { MUHO_NODE_TOKEN: 'tok' });
    expect(delegateHelp.code).toBe(0);
    expect(delegateHelp.out).toContain('--worktree');
    expect(delegateHelp.out).toContain('--lifecycle');
  });

  test('rejects unknown flags on `muho kanban upsert` instead of silently ignoring them', async () => {
    const res = await captureCli(
      ['kanban', 'upsert', 'card-1', '--title', 'Test', '--col', 'review', '--owner', 'Dev'],
      { MUHO_NODE_TOKEN: 'tok' },
    );
    expect(res.code).toBe(2);
    const parsed = JSON.parse(res.err) as { error: { kind: string; message: string } };
    expect(parsed.error.kind).toBe('invalid_args');
    expect(parsed.error.message).toContain('Unknown flag "--col"');
  });
});
