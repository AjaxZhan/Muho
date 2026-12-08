import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { HcConnectClient } from '@muho/hc-client';
import type { NodeConfig } from '@muho/shared';
import { reconcileMission } from '../src/index.ts';

const hasHc = Boolean(Bun.which('hc')) && process.env.MUHO_SKIP_HC_INTEGRATION !== '1';

describe.skipIf(!hasHc)('@muho/core real hc 0.1.23 reconcile convergence', () => {
  test('converges missing -> synced -> drifted (hot_label) -> stopped (respawn) -> orphaned (non-kill) on real hc', async () => {
    const hc = new HcConnectClient({ autoReconnect: false });
    const missionId = `muho-rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const spawnedAddresses = new Set<string>();
    const workDir = tmpdir();

    const parentNode: NodeConfig = {
      id: 'lead',
      description: 'root pure terminal',
      parent: null,
      hc: { machine: 'local', space: missionId, tag: 'lead', address: null },
      workspace: { path: workDir, isolation: 'none' },
      agent: null,
    };

    const childNode: NodeConfig = {
      id: 'runner',
      description: 'child pure terminal inheriting workspace',
      parent: 'lead',
      hc: { machine: 'local', space: missionId, tag: 'run', address: null },
      workspace: { path: '/should-inherit', isolation: 'none', inherit_from: 'lead' },
      agent: null,
    };

    const resolveLaunch = () => ({
      argv: ['/bin/sh', '-c', 'sleep 60'],
      cwd: workDir,
    });

    try {
      // Round 1: Both nodes missing -> spawn parent before child and converge to synced
      const r1 = await reconcileMission({
        missionId,
        desiredNodes: [childNode, parentNode], // reversed on purpose
        hc,
        resolveLaunch,
      });
      for (const a of r1.applied) spawnedAddresses.add(a.hcAddress);

      expect(r1.applied.map((a) => a.nodeId)).toEqual(['lead', 'runner']);
      expect(r1.after.every((e) => e.state === 'synced')).toBe(true);

      const leadAddr = r1.updatedNodes.find((n) => n.id === 'lead')?.hc.address ?? null;
      const runnerAddr = r1.updatedNodes.find((n) => n.id === 'runner')?.hc.address ?? null;
      if (!leadAddr || !runnerAddr) {
        throw new Error('Expected reconcileMission to backfill hc.address for both nodes');
      }

      const liveRunner = await hc.terminalGet(runnerAddr);
      expect(liveRunner.parent).toBe(leadAddr);
      expect(liveRunner.notify).toBe(false);
      expect(liveRunner.keep).toBe(true);
      expect(liveRunner.labels['muho.managed']).toBe('1');
      expect(liveRunner.labels['muho.parent']).toBe('lead');
      expect(liveRunner.labels['muho.tag']).toBe('run');

      // Round 2: Idempotent reconcile -> zero actions applied, still 100% synced
      const r2 = await reconcileMission({
        missionId,
        desiredNodes: r1.updatedNodes,
        hc,
        resolveLaunch,
      });
      expect(r2.applied).toHaveLength(0);
      expect(r2.after.every((e) => e.state === 'synced')).toBe(true);

      // Round 3: Hot-drift tag and reparent runner to root -> terminal.label zero-restart convergence
      const driftedNodes = r2.updatedNodes.map((n) =>
        n.id === 'runner' ? { ...n, parent: null, hc: { ...n.hc, tag: 'eval' } } : n,
      );
      const r3 = await reconcileMission({
        missionId,
        desiredNodes: driftedNodes,
        hc,
        resolveLaunch,
      });
      expect(r3.before.find((e) => e.nodeId === 'runner')?.state).toBe('drifted');
      expect(r3.applied).toHaveLength(1);
      expect(r3.applied[0].action).toBe('hot_label');
      expect(r3.applied[0].hcAddress).toBe(runnerAddr);
      expect(r3.after.every((e) => e.state === 'synced')).toBe(true);

      const hotUpdated = await hc.terminalGet(runnerAddr as string);
      expect(hotUpdated.labels['muho.tag']).toBe('eval');
      expect(hotUpdated.labels['muho.parent']).toBeUndefined();

      // Round 4: Kill lead -> detected as stopped; respawnStopped=true respawns & converges
      await hc.terminalKill(leadAddr as string);
      const r4 = await reconcileMission({
        missionId,
        desiredNodes: r3.updatedNodes,
        hc,
        respawnStopped: true,
        resolveLaunch,
      });
      for (const a of r4.applied) spawnedAddresses.add(a.hcAddress);
      expect(r4.before.find((e) => e.nodeId === 'lead')?.state).toBe('stopped');
      expect(r4.applied).toHaveLength(1);
      expect(r4.applied[0].nodeId).toBe('lead');
      expect(r4.after.find((e) => e.nodeId === 'lead')?.state).toBe('synced');
      expect(r4.after.find((e) => e.nodeId === 'runner')?.state).toBe('synced');

      // Round 5: Remove runner from desiredNodes -> detected as orphaned and NOT silently killed
      const onlyLead = r4.updatedNodes.filter((n) => n.id === 'lead');
      const r5 = await reconcileMission({
        missionId,
        desiredNodes: onlyLead,
        hc,
        resolveLaunch,
      });
      const orphan = r5.after.find((e) => e.nodeId === 'runner');
      expect(orphan?.state).toBe('orphaned');
      expect(orphan?.action).toBe('adopt_or_kill');
      const stillLive = await hc.terminalGet(runnerAddr as string);
      expect(stillLive.state).toBe('live');
    } finally {
      for (const addr of spawnedAddresses) {
        await hc.terminalKill(addr).catch(() => {});
        await hc.terminalRm(addr).catch(() => {});
      }
      await hc.close();
    }
  }, 20_000);
});
