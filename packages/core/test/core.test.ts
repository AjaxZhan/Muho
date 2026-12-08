import { describe, expect, test } from 'bun:test';
import { type HcMachine, type HcTerminal, MockHcClient } from '@muho/hc-client';
import type { NodeConfig } from '@muho/shared';
import {
  buildManagedLabels,
  CodexAdapter,
  computeReconcilePlan,
  reconcileMission,
  TerminalAdapter,
  topologicalSortNodes,
} from '../src/index.ts';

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

  test('prefers live terminal over historical finished terminal carrying same muho.node label', () => {
    const terminals: HcTerminal[] = [
      {
        address: 't2',
        name: null,
        cwd: '~/papers/icse27',
        state: 'live',
        status: { state: 'idle' },
        turn: 0,
        parent: null,
        labels: buildManagedLabels('icse27', writerNode),
        keep: true,
        notify: false,
        exit_code: null,
        reason: null,
      },
      {
        address: 't1',
        name: null,
        cwd: '~/papers/icse27',
        state: 'finished',
        status: null,
        turn: 1,
        parent: null,
        labels: buildManagedLabels('icse27', writerNode),
        keep: true,
        notify: false,
        exit_code: 1,
        reason: 'killed',
      },
    ];

    const plan = computeReconcilePlan('icse27', [writerNode], terminals, []);
    expect(plan[0].state).toBe('synced');
    expect(plan[0].hcAddress).toBe('t2');
  });

  test('reconcileMission spawns parent before child, inherits effective workspace, hot-labels drift, and converges idempotently', async () => {
    const hc = new MockHcClient({
      machines: [{ name: 'gpu-offline', state: 'needs_login' }],
    });

    // Deliberately put child BEFORE parent in desiredNodes to verify topological sorting
    const childRunner: NodeConfig = {
      id: 'exp_runner',
      description: 'pure terminal inheriting parent worktree',
      parent: 'exp_lead',
      hc: { machine: 'local', space: 'm1', tag: 'train', address: null },
      workspace: { path: '/fallback', isolation: 'none', inherit_from: 'exp_lead' },
      agent: null,
    };
    const parentLead: NodeConfig = {
      id: 'exp_lead',
      description: 'root node',
      parent: null,
      hc: { machine: 'local', space: 'm1', tag: 'lead', address: null },
      workspace: { path: '/repo', isolation: 'git-worktree' },
      agent: { client: 'codex', session_id: 'sess-1', role: 'lead' },
    };
    const offlineNode: NodeConfig = {
      id: 'remote_off',
      description: 'offline remote node',
      parent: 'exp_lead',
      hc: { machine: 'gpu-offline', space: 'm1', tag: 'remote', address: null },
      workspace: { path: '/remote', isolation: 'none' },
      agent: null,
    };

    const sorted = topologicalSortNodes([childRunner, offlineNode, parentLead]);
    expect(sorted.map((n) => n.id)).toEqual(['exp_lead', 'exp_runner', 'remote_off']);

    // Cycle detection guard
    expect(() =>
      topologicalSortNodes([
        { ...parentLead, id: 'a', parent: 'b' },
        { ...childRunner, id: 'b', parent: 'a' },
      ]),
    ).toThrow(/Cycle detected/);

    // Connecting / unknown remote machine classified as machine_offline (NEVER missing)
    const connPlan = computeReconcilePlan(
      'icse27',
      [remoteNode],
      [],
      [{ name: 'gpu-box', state: 'connecting' }],
    );
    expect(connPlan[0].state).toBe('machine_offline');
    const unknownPlan = computeReconcilePlan('icse27', [remoteNode], [], []);
    expect(unknownPlan[0].state).toBe('machine_offline');

    // Round 1: missing -> spawn in topological order; offline -> prompt_login (not spawned)
    const r1 = await reconcileMission({
      missionId: 'm1',
      desiredNodes: [childRunner, offlineNode, parentLead],
      hc,
      effectiveWorkspaces: { exp_lead: '/repo/.muho-worktrees/m1/exp_lead' },
    });

    expect(r1.applied.map((a) => a.nodeId)).toEqual(['exp_lead', 'exp_runner']);
    expect(r1.applied[1].effectiveWorkspacePath).toBe('/repo/.muho-worktrees/m1/exp_lead');

    const childTerm = await hc.terminalGet(r1.applied[1].hcAddress);
    expect(childTerm.parent).toBe(r1.applied[0].hcAddress);
    expect(childTerm.cwd).toBe('/repo/.muho-worktrees/m1/exp_lead');
    expect(childTerm.notify).toBe(false);
    expect(childTerm.keep).toBe(true);
    expect(childTerm.labels['muho.managed']).toBe('1');
    expect(childTerm.labels['muho.parent']).toBe('exp_lead');

    const afterById = new Map(r1.after.map((e) => [e.nodeId, e]));
    expect(afterById.get('exp_lead')?.state).toBe('synced');
    expect(afterById.get('exp_runner')?.state).toBe('synced');
    expect(afterById.get('remote_off')?.state).toBe('machine_offline');

    // Round 2: mutate tag & reparent childRunner -> hot-update via terminal.label (same hcAddress)
    const driftedNodes = r1.updatedNodes.map((n) =>
      n.id === 'exp_runner' ? { ...n, parent: null, hc: { ...n.hc, tag: 'eval' } } : n,
    );
    const r2 = await reconcileMission({
      missionId: 'm1',
      desiredNodes: driftedNodes,
      hc,
      effectiveWorkspaces: r1.effectiveWorkspaces,
    });
    expect(r2.applied).toHaveLength(1);
    expect(r2.applied[0].action).toBe('hot_label');
    expect(r2.applied[0].hcAddress).toBe(childTerm.address);
    const updatedChild = await hc.terminalGet(childTerm.address);
    expect(updatedChild.labels['muho.tag']).toBe('eval');
    expect(updatedChild.labels['muho.parent']).toBeUndefined();
    expect(r2.after.find((e) => e.nodeId === 'exp_runner')?.state).toBe('synced');

    // Round 3: kill exp_lead -> detected as stopped; with respawnStopped=true resumes cleanly
    await hc.terminalKill(r1.applied[0].hcAddress);
    const r3Dry = await reconcileMission({
      missionId: 'm1',
      desiredNodes: r2.updatedNodes,
      hc,
      respawnStopped: false,
    });
    expect(r3Dry.before.find((e) => e.nodeId === 'exp_lead')?.state).toBe('stopped');
    expect(r3Dry.applied).toHaveLength(0);

    const r3Align = await reconcileMission({
      missionId: 'm1',
      desiredNodes: r2.updatedNodes,
      hc,
      respawnStopped: true,
    });
    expect(r3Align.applied).toHaveLength(1);
    expect(r3Align.applied[0].action).toBe('resume');
    expect(r3Align.after.find((e) => e.nodeId === 'exp_lead')?.state).toBe('synced');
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

  test('buildManagedLabels attaches Herdr App space labels when herdrSpaceId is provided without causing drift', () => {
    const labels = buildManagedLabels('m-sync', writerNode, {
      herdrSpaceId: 'sp41608209ed7fc9d734c1155646ccad86',
    });
    expect(labels['herdr.space']).toBe('sp41608209ed7fc9d734c1155646ccad86');
    expect(labels['herdr.seen']).toBe('0');
    expect(labels['herdr.tab']).toMatch(/^tb[0-9a-f]{32}$/);
    expect(labels.where).toBe('icse27 / writing');

    // Hot label update preserves herdr.space without resetting herdr.seen / herdr.tab
    const updateLabels = buildManagedLabels('m-sync', writerNode, {
      forLabelUpdate: true,
      herdrSpaceId: 'sp41608209ed7fc9d734c1155646ccad86',
    });
    expect(updateLabels['herdr.space']).toBe('sp41608209ed7fc9d734c1155646ccad86');
    expect(updateLabels['herdr.seen']).toBeUndefined();
    expect(updateLabels['herdr.tab']).toBeUndefined();

    // Mutating herdr.seen in Herdr App must never trigger false reconciler drift
    const liveWithSeen: HcTerminal = {
      address: 't99',
      name: null,
      cwd: '~/papers/icse27',
      state: 'live',
      status: { state: 'idle' },
      turn: 0,
      parent: null,
      labels: { ...labels, 'herdr.seen': '42' },
      keep: true,
      notify: false,
      exit_code: null,
      reason: null,
    };
    const plan = computeReconcilePlan('m-sync', [writerNode], [liveWithSeen], []);
    expect(plan[0].state).toBe('synced');
  });
});
