import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inferMissionFromCwd, resolveCliContext } from '../src/index.ts';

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
});
