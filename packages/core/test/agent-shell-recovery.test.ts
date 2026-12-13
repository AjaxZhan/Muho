import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HcTerminal, MockHcClient } from '@muho/hc-client';
import type { NodeConfig } from '@muho/shared';
import {
  computeReconcilePlan,
  isAgentTerminalFallenBackToShell,
  isTerminalForegroundShell,
  MuhoDaemon,
  reconcileMission,
} from '../src/index.ts';

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function makeTerm(overrides: Partial<HcTerminal> = {}): HcTerminal {
  return {
    address: 't89',
    name: null,
    cwd: '/tmp/ws',
    state: 'live',
    status: null,
    turn: 1,
    parent: null,
    labels: {},
    keep: true,
    notify: false,
    exit_code: null,
    reason: null,
    created_ms: Date.now() - 120_000,
    ...overrides,
  };
}

describe('Agent shell-fallback detection & auto-recovery', () => {
  const tempDirs: string[] = [];

  function makeTempHome(): string {
    const dir = mkdtempSync(join(tmpdir(), 'muho-recovery-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('isAgentTerminalFallenBackToShell distinguishes reboot bare-shell fallback from healthy agents and startup wrappers', () => {
    const now = Date.now();

    // 1. Reboot fallback: live, status=null, argv=['/bin/zsh', '-l'], foreground=zsh
    const rebootedCodex = makeTerm({
      argv: ['/bin/zsh', '-l'],
      status: null,
      foreground: { argv: ['/bin/zsh', '-l'], cwd: '/tmp/ws', name: 'zsh', pid: 1175 },
      pid: 1175,
    });
    expect(isAgentTerminalFallenBackToShell(rebootedCodex, { nowMs: now })).toBe(true);
    expect(isTerminalForegroundShell(rebootedCodex)).toBe(true);

    // 2. macOS login shell `-zsh`
    const loginDashZsh = makeTerm({
      argv: ['/bin/zsh', '-l'],
      status: null,
      foreground: { argv: ['-zsh'], cwd: '/tmp/ws', name: 'zsh', pid: 1175 },
    });
    expect(isAgentTerminalFallenBackToShell(loginDashZsh, { nowMs: now })).toBe(true);

    // 3. Healthy Codex/AGY with OSC 7501 status
    const healthyAgy = makeTerm({
      argv: ['/bin/zsh', '-l'],
      status: { app: 'antigravity', state: 'done', msg: 'done' },
      foreground: { argv: ['agy', '--dangerously-skip-permissions'], name: 'agy', pid: 58760 },
    });
    expect(isAgentTerminalFallenBackToShell(healthyAgy, { nowMs: now })).toBe(false);
    expect(isTerminalForegroundShell(healthyAgy)).toBe(false);

    // 4. Healthy non-OSC-7501 harness (e.g. pi / opencode / kimi) with status=null
    const healthyOpencode = makeTerm({
      argv: ['/bin/zsh', '-lc', 'source ~/.zshrc; exec "$@"', '--', 'opencode'],
      status: null,
      foreground: { argv: ['opencode', '--session', 's1'], name: 'opencode', pid: 4412 },
    });
    expect(isAgentTerminalFallenBackToShell(healthyOpencode, { nowMs: now })).toBe(false);
    expect(isTerminalForegroundShell(healthyOpencode)).toBe(false);

    // 5. Startup grace period: just launched via wrapArgvWithShellProfile, still sourcing ~/.zshrc
    const bootingWrapper = makeTerm({
      argv: ['/bin/zsh', '-lc', 'source ~/.zshrc; exec "$@"', '--', 'codex', '--yolo'],
      status: null,
      created_ms: now - 500,
      foreground: { argv: ['/bin/zsh', '-lc', 'source ~/.zshrc; exec "$@"'], name: 'zsh', pid: 99 },
    });
    expect(
      isAgentTerminalFallenBackToShell(bootingWrapper, {
        nowMs: now,
        recentLaunchAtMs: now - 500,
      }),
    ).toBe(false);
    // DeliveryEngine MUST still refuse to inject while shell wrapper is in foreground
    expect(isTerminalForegroundShell(bootingWrapper)).toBe(true);

    // 6. Finished terminal is handled by state !== 'live' branch, not shell-fallback
    expect(isAgentTerminalFallenBackToShell(makeTerm({ state: 'finished' }))).toBe(false);
  });

  test('computeReconcilePlan & reconcileMission classify shell-fallback Agent Nodes as stopped (resume) while leaving Pure Terminals synced', async () => {
    const hc = new MockHcClient();
    const codexNode: NodeConfig = {
      id: 'analysizer',
      description: 'Codex analyzer',
      parent: null,
      hc: { machine: 'local', space: 'tse', tag: 'analysizer', address: null },
      workspace: { path: '/tmp/tse', isolation: 'none' },
      agent: { client: 'codex', session_id: 'sess-codex-1', role: 'analyzer', config: {} },
    };
    const pureTermNode: NodeConfig = {
      id: 'runner',
      description: 'Pure terminal',
      parent: null,
      hc: { machine: 'local', space: 'tse', tag: 'runner', address: null },
      workspace: { path: '/tmp/tse', isolation: 'none' },
      agent: null,
    };

    const r1 = await reconcileMission({
      missionId: 'tse',
      desiredNodes: [codexNode, pureTermNode],
      hc,
    });
    expect(r1.after.every((e) => e.state === 'synced')).toBe(true);

    const codexAddr = must(
      r1.updatedNodes.find((n) => n.id === 'analysizer')?.hc.address,
      'codexAddr',
    );
    const runnerAddr = must(
      r1.updatedNodes.find((n) => n.id === 'runner')?.hc.address,
      'runnerAddr',
    );

    // Simulate reboot: BOTH terminals come back as bare `/bin/zsh -l`
    hc.simulateShellFallback(codexAddr);
    hc.simulateShellFallback(runnerAddr);

    const observed = await hc.terminalList({ all: true });
    const plan = computeReconcilePlan('tse', r1.updatedNodes, observed, []);

    const codexPlan = must(
      plan.find((e) => e.nodeId === 'analysizer'),
      'codexPlan',
    );
    const runnerPlan = must(
      plan.find((e) => e.nodeId === 'runner'),
      'runnerPlan',
    );
    expect(codexPlan.state).toBe('stopped');
    expect(codexPlan.action).toBe('resume');
    expect(codexPlan.reason).toBe('shell_fallback');
    // Pure terminal MUST remain synced (never treated as lost!)
    expect(runnerPlan.state).toBe('synced');
    expect(runnerPlan.action).toBe('none');
    // Must not falsely emit an orphan entry for the shell-fallback address
    expect(plan.some((e) => e.state === 'orphaned')).toBe(false);

    // Reconcile with respawnStopped=true kills stale bare shell & resumes Codex cleanly
    const r2 = await reconcileMission({
      missionId: 'tse',
      desiredNodes: r1.updatedNodes,
      hc,
      respawnStopped: true,
    });
    expect(r2.applied.map((a) => `${a.nodeId}:${a.action}`)).toEqual(['analysizer:resume']);
    expect(r2.after.every((e) => e.state === 'synced')).toBe(true);

    const oldCodexTerm = await hc.terminalGet(codexAddr);
    expect(oldCodexTerm.state).toBe('finished');
    const newCodexAddr = must(
      r2.updatedNodes.find((n) => n.id === 'analysizer')?.hc.address,
      'newCodexAddr',
    );
    expect(newCodexAddr).not.toBe(codexAddr);
    expect(hc.getTerminalArgv(newCodexAddr)).toContain('resume');
    expect(hc.getTerminalArgv(newCodexAddr)).toContain('sess-codex-1');
  });

  test('Daemon ensure-alive auto-recovers Agent Nodes (Codex/AGY), skips Pure Terminals, respects machine_offline & circuit breaker, and guards DeliveryEngine', async () => {
    const home = makeTempHome();
    const hc = new MockHcClient({
      machines: [{ name: 'gpu-1', state: 'needs_login' }],
    });
    const daemon = new MuhoDaemon({
      muhoHome: home,
      port: 0,
      hc,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    try {
      // Create mission with Codex node, AGY node, Pure Terminal node, and offline remote Codex node
      const createRes = await fetch(`${info.url}/api/ui/missions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'm-rec', name: 'Recovery Test', background: '' },
            nodes: [
              {
                id: 'codex_a',
                description: 'Codex worker',
                parent: null,
                hc: { machine: 'local', space: 'm-rec', tag: 'codex_a', address: null },
                workspace: { path: home, isolation: 'none' },
                agent: { client: 'codex', session_id: 'codex-sess-42', role: 'worker', config: {} },
              },
              {
                id: 'agy_b',
                description: 'AGY worker',
                parent: null,
                hc: { machine: 'local', space: 'm-rec', tag: 'agy_b', address: null },
                workspace: { path: home, isolation: 'none' },
                agent: { client: 'agy', session_id: 'agy-conv-99', role: 'writer', config: {} },
              },
              {
                id: 'shell_c',
                description: 'Pure shell',
                parent: null,
                hc: { machine: 'local', space: 'm-rec', tag: 'shell_c', address: null },
                workspace: { path: home, isolation: 'none' },
                agent: null,
              },
              {
                id: 'remote_d',
                description: 'Remote codex',
                parent: null,
                hc: { machine: 'gpu-1', space: 'm-rec', tag: 'remote_d', address: null },
                workspace: { path: '/remote/ws', isolation: 'none' },
                agent: { client: 'codex', session_id: 'rem-1', role: 'gpu', config: {} },
              },
            ],
            shared: { dir: 'shared' },
          },
        }),
      });
      expect(createRes.status).toBe(201);

      // Reconcile to spawn local nodes (remote_d stays machine_offline)
      const recRes = await fetch(`${info.url}/api/ui/missions/m-rec/reconcile`, {
        method: 'POST',
        headers,
      });
      expect(recRes.status).toBe(200);

      const snap1 = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec`, { headers })
      ).json()) as {
        nodes: Array<{
          id: string;
          hc: { address: string | null };
          reconcile_state: string;
          agent_lost: boolean;
          agent_lost_reason: string | null;
        }>;
      };
      const codexAddr1 = must(
        snap1.nodes.find((n) => n.id === 'codex_a')?.hc.address,
        'codexAddr1',
      );
      const agyAddr1 = must(snap1.nodes.find((n) => n.id === 'agy_b')?.hc.address, 'agyAddr1');
      const shellAddr1 = must(
        snap1.nodes.find((n) => n.id === 'shell_c')?.hc.address,
        'shellAddr1',
      );

      // Clear startup grace timestamps to simulate long-running terminals before reboot
      (daemon as unknown as { recentNodeLaunchAt: Map<string, number> }).recentNodeLaunchAt.clear();

      // Simulate reboot fallback on codex_a, agy_b, and shell_c
      hc.simulateShellFallback(codexAddr1);
      hc.simulateShellFallback(agyAddr1);
      hc.simulateShellFallback(shellAddr1);

      // 1) Snapshot MUST honestly report codex_a & agy_b as stopped + agent_lost=true (shell_fallback),
      // while shell_c remains synced + agent_lost=false!
      const snapLost = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec`, { headers })
      ).json()) as typeof snap1;
      const codexSnap = must(
        snapLost.nodes.find((n) => n.id === 'codex_a'),
        'codexSnap',
      );
      const agySnap = must(
        snapLost.nodes.find((n) => n.id === 'agy_b'),
        'agySnap',
      );
      const shellSnap = must(
        snapLost.nodes.find((n) => n.id === 'shell_c'),
        'shellSnap',
      );
      expect(codexSnap.reconcile_state).toBe('stopped');
      expect(codexSnap.agent_lost).toBe(true);
      expect(codexSnap.agent_lost_reason).toBe('shell_fallback');
      expect(agySnap.reconcile_state).toBe('stopped');
      expect(agySnap.agent_lost).toBe(true);
      expect(agySnap.agent_lost_reason).toBe('shell_fallback');
      expect(shellSnap.reconcile_state).toBe('synced');
      expect(shellSnap.agent_lost).toBe(false);

      // 2) Pure Terminal ensure-alive MUST be a no-op (`not_agent`) and keep original address
      const shellEnsure = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/shell_c/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as { ok: boolean; status: string; address: string | null };
      expect(shellEnsure.ok).toBe(true);
      expect(shellEnsure.status).toBe('not_agent');
      expect(shellEnsure.address).toBe(shellAddr1);

      // 3) Offline remote Agent Node MUST NOT respawn (`machine_offline`)
      const remoteEnsure = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/remote_d/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as { ok: boolean; status: string };
      expect(remoteEnsure.ok).toBe(false);
      expect(remoteEnsure.status).toBe('machine_offline');

      // 4) DeliveryEngine MUST NOT inject `<muho_msg>` into bare-shell agy_b; instead it defers & triggers auto-recovery!
      const sendRes = await fetch(`${info.url}/api/ui/missions/m-rec/nodes/agy_b/send`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content: 'please check R2 table' }),
      });
      expect(sendRes.status).toBe(202);
      // Confirm ZERO messages were injected into the old bare-shell address!
      expect(hc.sentMessages.some((m) => m.terminal === agyAddr1)).toBe(false);

      // Wait briefly for background onEnsureAgentAlive triggered by DeliveryEngine to complete
      await new Promise((r) => setTimeout(r, 80));
      const snapAfterDeliveryRecover = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec`, { headers })
      ).json()) as typeof snap1;
      const agyAddr2 = must(
        snapAfterDeliveryRecover.nodes.find((n) => n.id === 'agy_b')?.hc.address,
        'agyAddr2',
      );
      expect(agyAddr2).not.toBe(agyAddr1);
      expect((await hc.terminalGet(agyAddr1)).state).toBe('finished');
      expect(hc.getTerminalArgv(agyAddr2)?.join(' ')).toContain('--conversation');
      expect(hc.getTerminalArgv(agyAddr2)?.join(' ')).toContain('agy-conv-99');

      // 5) Clicking into codex_a calls ensure-alive -> recovers with `codex ... resume codex-sess-42`
      const codexEnsure1 = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/codex_a/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as {
        ok: boolean;
        status: string;
        address: string | null;
        action?: string;
        reason?: string;
        session_id?: string | null;
      };
      expect(codexEnsure1.ok).toBe(true);
      expect(codexEnsure1.status).toBe('recovered');
      expect(codexEnsure1.action).toBe('resume');
      expect(codexEnsure1.reason).toBe('shell_fallback');
      expect(codexEnsure1.session_id).toBe('codex-sess-42');
      const codexEnsure1Addr = must(codexEnsure1.address, 'codexEnsure1.address');
      expect(codexEnsure1Addr).not.toBe(codexAddr1);
      expect(hc.getTerminalArgv(codexEnsure1Addr)?.join(' ')).toContain('resume');
      expect(hc.getTerminalArgv(codexEnsure1Addr)?.join(' ')).toContain('codex-sess-42');

      // Subsequent ensure-alive while healthy returns `alive` without restarting again
      const codexEnsureAlive = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/codex_a/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as { ok: boolean; status: string; address: string | null };
      expect(codexEnsureAlive.status).toBe('alive');
      expect(codexEnsureAlive.address).toBe(codexEnsure1Addr);

      // 6) Circuit breaker: after healthy check resets breaker, 2 rapid crashes recover, 3rd opens circuit
      (daemon as unknown as { recentNodeLaunchAt: Map<string, number> }).recentNodeLaunchAt.clear();
      hc.simulateShellFallback(codexEnsure1Addr);
      const codexEnsure2 = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/codex_a/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as { ok: boolean; status: string; address: string | null };
      expect(codexEnsure2.status).toBe('recovered');
      const codexEnsure2Addr = must(codexEnsure2.address, 'codexEnsure2.address');

      (daemon as unknown as { recentNodeLaunchAt: Map<string, number> }).recentNodeLaunchAt.clear();
      hc.simulateShellFallback(codexEnsure2Addr);
      const codexEnsure3 = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/codex_a/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as { ok: boolean; status: string; address: string | null };
      expect(codexEnsure3.status).toBe('recovered');
      const codexEnsure3Addr = must(codexEnsure3.address, 'codexEnsure3.address');

      (daemon as unknown as { recentNodeLaunchAt: Map<string, number> }).recentNodeLaunchAt.clear();
      hc.simulateShellFallback(codexEnsure3Addr);
      const codexEnsure4 = (await (
        await fetch(`${info.url}/api/ui/missions/m-rec/nodes/codex_a/ensure-alive`, {
          method: 'POST',
          headers,
        })
      ).json()) as { ok: boolean; status: string };
      expect(codexEnsure4.ok).toBe(false);
      expect(codexEnsure4.status).toBe('circuit_open');

      // Manual /resume resets the circuit breaker and succeeds
      const manualResume = await fetch(`${info.url}/api/ui/missions/m-rec/nodes/codex_a/resume`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fresh: false }),
      });
      expect(manualResume.status).toBe(200);
    } finally {
      await daemon.stop();
    }
  });

  test('Global Operator supports shell-fallback detection, session_id resume, and ensure-alive (while skipping pure shell operators)', async () => {
    const home = makeTempHome();
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      port: 0,
      hc,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    try {
      // Create a Codex Operator and a Pure Shell Operator
      const opCodexRes = await fetch(`${info.url}/api/ui/operators`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Codex 总控 #1', client: 'codex', cwd: home }),
      });
      expect(opCodexRes.status).toBe(201);
      const { operator: opCodex } = (await opCodexRes.json()) as {
        operator: { id: string; hcAddress: string };
      };

      const opShellRes = await fetch(`${info.url}/api/ui/operators`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Shell 总控', client: 'terminal', cwd: home }),
      });
      expect(opShellRes.status).toBe(201);
      const { operator: opShell } = (await opShellRes.json()) as {
        operator: { id: string; hcAddress: string };
      };

      // Persist a sessionId on opCodex (as if captured from a previous turn)
      (
        daemon as unknown as {
          store: {
            updateOperatorSession: (id: string, patch: { sessionId: string }) => unknown;
          };
          recentOperatorLaunchAt: Map<string, number>;
        }
      ).store.updateOperatorSession(opCodex.id, { sessionId: 'op-codex-sess-7' });
      (
        daemon as unknown as { recentOperatorLaunchAt: Map<string, number> }
      ).recentOperatorLaunchAt.clear();

      // Simulate reboot fallback on both operators
      hc.simulateShellFallback(opCodex.hcAddress);
      hc.simulateShellFallback(opShell.hcAddress);

      // GET /operators must report opCodex as stopped + agentLost=true, opShell as idle + agentLost=false
      const listRes = (await (await fetch(`${info.url}/api/ui/operators`, { headers })).json()) as {
        operators: Array<{
          id: string;
          hcStatus: string;
          agentLost?: boolean;
          agentLostReason?: string | null;
        }>;
      };
      const listedCodex = must(
        listRes.operators.find((o) => o.id === opCodex.id),
        'listedCodex',
      );
      const listedShell = must(
        listRes.operators.find((o) => o.id === opShell.id),
        'listedShell',
      );
      expect(listedCodex.hcStatus).toBe('stopped');
      expect(listedCodex.agentLost).toBe(true);
      expect(listedCodex.agentLostReason).toBe('shell_fallback');
      expect(listedShell.hcStatus).toBe('idle');
      expect(listedShell.agentLost).toBe(false);

      // Shell operator ensure-alive is a no-op
      const shellEnsure = (await (
        await fetch(`${info.url}/api/ui/operators/${opShell.id}/ensure-alive`, {
          method: 'POST',
          headers,
          body: '{}',
        })
      ).json()) as { ok: boolean; status: string };
      expect(shellEnsure.status).toBe('not_agent');

      // Codex operator ensure-alive recovers and passes `resume op-codex-sess-7`
      const codexEnsure = (await (
        await fetch(`${info.url}/api/ui/operators/${opCodex.id}/ensure-alive`, {
          method: 'POST',
          headers,
          body: '{}',
        })
      ).json()) as {
        ok: boolean;
        status: string;
        action?: string;
        reason?: string;
        operator: { hcAddress: string; sessionId: string | null };
      };
      expect(codexEnsure.ok).toBe(true);
      expect(codexEnsure.status).toBe('recovered');
      expect(codexEnsure.action).toBe('resume');
      expect(codexEnsure.reason).toBe('shell_fallback');
      expect(codexEnsure.operator.hcAddress).not.toBe(opCodex.hcAddress);
      expect(codexEnsure.operator.sessionId).toBe('op-codex-sess-7');
      expect(hc.getTerminalArgv(codexEnsure.operator.hcAddress)?.join(' ')).toContain('resume');
      expect(hc.getTerminalArgv(codexEnsure.operator.hcAddress)?.join(' ')).toContain(
        'op-codex-sess-7',
      );
    } finally {
      await daemon.stop();
    }
  });
});
