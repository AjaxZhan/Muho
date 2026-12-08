import type { HcMachine, HcTerminal } from '@muho/hc-client';
import type { NodeConfig, ReconcileState } from '@muho/shared';

export interface ReconcileEntry {
  nodeId: string;
  state: ReconcileState;
  hcAddress: string | null;
  action: 'none' | 'spawn' | 'resume' | 'hot_label' | 'prompt_login' | 'adopt_or_kill';
  detail: string;
}

/**
 * Pure six-state Topology Reconciler (see docs/architecture/02-hc-bridge-and-reconcile.md).
 * Crucial invariant: nodes on offline machines (needs_login / unreachable) are classified
 * as `machine_offline`, NEVER `stopped`, so Reconciler never spawns duplicate remote nodes.
 */
export function computeReconcilePlan(
  missionId: string,
  desiredNodes: NodeConfig[],
  observedTerminals: HcTerminal[],
  machines: HcMachine[],
): ReconcileEntry[] {
  const machineMap = new Map(machines.map((m) => [m.name, m]));
  const terminalByAddr = new Map(observedTerminals.map((t) => [t.address, t]));
  const terminalByNodeId = new Map<string, HcTerminal>();

  for (const t of observedTerminals) {
    if (t.labels['muho.mission'] === missionId && t.labels['muho.node']) {
      terminalByNodeId.set(t.labels['muho.node'], t);
    }
  }

  const results: ReconcileEntry[] = [];
  const desiredIds = new Set(desiredNodes.map((n) => n.id));

  for (const node of desiredNodes) {
    if (node.hc.machine !== 'local') {
      const m = machineMap.get(node.hc.machine);
      if (m && (m.state === 'needs_login' || m.state === 'unreachable')) {
        results.push({
          nodeId: node.id,
          state: 'machine_offline',
          hcAddress: node.hc.address,
          action: 'prompt_login',
          detail: `Machine "${node.hc.machine}" is ${m.state}; run \`hc machine login ${node.hc.machine}\``,
        });
        continue;
      }
    }

    const matched =
      (node.hc.address ? terminalByAddr.get(node.hc.address) : undefined) ??
      terminalByNodeId.get(node.id);

    if (!matched) {
      results.push({
        nodeId: node.id,
        state: 'missing',
        hcAddress: null,
        action: 'spawn',
        detail: `No terminal found on ${node.hc.machine}; will spawn in ${node.hc.space}/${node.hc.tag}`,
      });
      continue;
    }

    if (matched.state !== 'live') {
      results.push({
        nodeId: node.id,
        state: 'stopped',
        hcAddress: matched.address,
        action: node.agent ? 'resume' : 'spawn',
        detail: node.agent
          ? `Terminal ${matched.address} exited; will respawn and --resume ${node.agent.session_id ?? 'latest'}`
          : `Pure terminal ${matched.address} exited; will respawn`,
      });
      continue;
    }

    const expectedParent = node.parent ?? '';
    const labelDrift =
      (matched.labels['muho.parent'] ?? '') !== expectedParent ||
      matched.labels['muho.space'] !== node.hc.space ||
      matched.labels['muho.tag'] !== node.hc.tag;

    if (labelDrift) {
      results.push({
        nodeId: node.id,
        state: 'drifted',
        hcAddress: matched.address,
        action: 'hot_label',
        detail: `hc labels differ from mission.yaml; hot-updating via terminal.label`,
      });
      continue;
    }

    results.push({
      nodeId: node.id,
      state: 'synced',
      hcAddress: matched.address,
      action: 'none',
      detail: 'In sync with hc-core',
    });
  }

  for (const t of observedTerminals) {
    if (t.state === 'live' && t.labels['muho.mission'] === missionId) {
      const nid = t.labels['muho.node'] ?? t.address;
      if (!desiredIds.has(nid)) {
        results.push({
          nodeId: nid,
          state: 'orphaned',
          hcAddress: t.address,
          action: 'adopt_or_kill',
          detail: `Live terminal ${t.address} belongs to mission "${missionId}" but is absent from mission.yaml`,
        });
      }
    }
  }

  return results;
}
