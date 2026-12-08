import { describe, expect, test } from 'bun:test';
import type { HcMachine, HcTerminal } from '@muho/hc-client';
import type { NodeConfig } from '@muho/shared';
import { CodexAdapter, computeReconcilePlan, TerminalAdapter } from '../src/index.ts';

describe('@muho/core reconciler & harnesses', () => {
  const writerNode: NodeConfig = {
    id: 'writer',
    description: 'local writer',
    parent: null,
    hc: { machine: 'local', space: 'icse27', tag: 'writing', address: 't1' },
    workspace: { path: '~/papers/icse27', isolation: 'none' },
    agent: {
      client: 'codex',
      session_id: 's1',
      role: 'write',
      config: { model: 'o3', effort: 'high' },
    },
  };

  const remoteNode: NodeConfig = {
    id: 'exp_r2',
    description: 'remote ablation',
    parent: 'writer',
    hc: { machine: 'gpu-box', space: 'icse27', tag: 'exp-r2', address: 'gpu-box/t5' },
    workspace: { path: '/data/code', isolation: 'git-worktree' },
    agent: { client: 'codex', session_id: 's2', role: 'ablation' },
  };

  test('marks remote nodes as machine_offline (NEVER stopped) when machine needs_login', () => {
    const machines: HcMachine[] = [{ name: 'gpu-box', state: 'needs_login' }];
    const terminals: HcTerminal[] = [
      {
        address: 't1',
        name: 'icse27--writer',
        cwd: '~/papers/icse27',
        state: 'live',
        status: { state: 'idle' },
        turn: 1,
        parent: null,
        labels: {
          'muho.mission': 'icse27',
          'muho.node': 'writer',
          'muho.parent': '',
          'muho.space': 'icse27',
          'muho.tag': 'writing',
        },
        keep: true,
        notify: false,
        exit_code: null,
        reason: null,
      },
    ];

    const plan = computeReconcilePlan('icse27', [writerNode, remoteNode], terminals, machines);
    const byId = new Map(plan.map((p) => [p.nodeId, p]));
    expect(byId.get('writer')?.state).toBe('synced');
    expect(byId.get('exp_r2')?.state).toBe('machine_offline');
    expect(byId.get('exp_r2')?.action).toBe('prompt_login');
  });

  test('detects drifted labels and orphaned terminals without silent kill', () => {
    const terminals: HcTerminal[] = [
      {
        address: 't1',
        name: 'icse27--writer',
        cwd: '~/papers/icse27',
        state: 'live',
        status: { state: 'done' },
        turn: 2,
        parent: null,
        labels: {
          'muho.mission': 'icse27',
          'muho.node': 'writer',
          'muho.parent': '',
          'muho.space': 'icse27',
          'muho.tag': 'old-tag',
        },
        keep: true,
        notify: false,
        exit_code: null,
        reason: null,
      },
      {
        address: 't99',
        name: 'icse27--ghost',
        cwd: '/tmp',
        state: 'live',
        status: { state: 'idle' },
        turn: 0,
        parent: null,
        labels: {
          'muho.mission': 'icse27',
          'muho.node': 'ghost',
        },
        keep: true,
        notify: false,
        exit_code: null,
        reason: null,
      },
    ];

    const plan = computeReconcilePlan('icse27', [writerNode], terminals, []);
    const byId = new Map(plan.map((p) => [p.nodeId, p]));
    expect(byId.get('writer')?.state).toBe('drifted');
    expect(byId.get('writer')?.action).toBe('hot_label');
    expect(byId.get('ghost')?.state).toBe('orphaned');
    expect(byId.get('ghost')?.action).toBe('adopt_or_kill');
  });

  test('CodexAdapter enforces --no-daemon, never sets CODEX_HOME, and wires unix socket --add-dir', () => {
    const adapter = new CodexAdapter();
    const { argv, env } = adapter.buildLaunchArgv(
      {
        missionId: 'icse27',
        node: writerNode,
        effectiveWorkspacePath: '~/papers/icse27',
        nodeToken: 'tok-secret',
        hubSock: '/tmp/muho-gpu-box/hub.sock',
        developerInstructions: 'Follow Muho protocol.',
      },
      { remoteBinDir: '$HOME/.muho/bin' },
    );

    expect(argv[0]).toBe('codex');
    expect(argv).toContain('--no-daemon');
    expect(argv).toContain('--add-dir');
    expect(argv).toContain('/tmp/muho-gpu-box');
    expect(env.CODEX_HOME).toBeUndefined();
    expect(env.MUHO_NODE_TOKEN).toBe('tok-secret');
    expect(env.MUHO_HUB_SOCK).toBe('/tmp/muho-gpu-box/hub.sock');

    const termAdapter = new TerminalAdapter();
    expect(termAdapter.capabilities.emitsOsc7501).toBe(false);
  });
});
