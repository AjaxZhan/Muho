import { createHash } from 'node:crypto';
import type { HcClient, HcDisplayFacts, HcMachine, HcTerminal } from '@muho/hc-client';
import type { NodeConfig, ReconcileState } from '@muho/shared';
import { getHarnessAdapter, TerminalAdapter } from './harnesses/index.ts';
import type { HerdrSpaceSyncService } from './herdr-sync.ts';

export interface ReconcileEntry {
  nodeId: string;
  state: ReconcileState;
  hcAddress: string | null;
  action:
    | 'none'
    | 'spawn'
    | 'resume'
    | 'hot_label'
    | 'cold_restart'
    | 'prompt_login'
    | 'adopt_or_kill';
  detail: string;
}

export interface ReconcileLaunchSpec {
  argv?: string[];
  line?: string;
  cwd?: string;
  env?: Record<string, string>;
  name?: string;
  display?: HcDisplayFacts;
  size?: { cols: number; rows: number };
}

export interface ReconcileAppliedAction {
  nodeId: string;
  action: 'spawn' | 'resume' | 'hot_label';
  hcAddress: string;
  effectiveWorkspacePath: string;
}

export interface ReconcileMissionOptions {
  missionId: string;
  desiredNodes: NodeConfig[];
  hc: HcClient;
  /** Compute plan without mutating hc-core (default: false). */
  dryRun?: boolean;
  /** Respawn/resume nodes in `stopped` state (default: false — requires explicit align). */
  respawnStopped?: boolean;
  /** Optional pre-resolved effective workspace paths keyed by nodeId (e.g. git worktrees). */
  effectiveWorkspaces?: Record<string, string>;
  /** Optional map of Herdr App space display name (or ID) -> `sp...` ID for live Herdr App sidebar visibility. */
  herdrSpaceByName?: Record<string, string>;
  /** Optional Herdr App `herdr-app` document sync service to register Spaces/Tabs natively in Herdr App. */
  herdrSync?: HerdrSpaceSyncService;
  /** Custom launch spec resolver; falls back to HarnessAdapter / plain shell when omitted. */
  resolveLaunch?: (ctx: {
    missionId: string;
    node: NodeConfig;
    action: 'spawn' | 'resume';
    effectiveWorkspacePath: string;
  }) => ReconcileLaunchSpec | Promise<ReconcileLaunchSpec>;
}

export interface ReconcileMissionResult {
  before: ReconcileEntry[];
  applied: ReconcileAppliedAction[];
  after: ReconcileEntry[];
  updatedNodes: NodeConfig[];
  effectiveWorkspaces: Record<string, string>;
}

/** Labels stripped when detaching a terminal from Muho without killing it (preserves Herdr labels). */
export const MUHO_DETACH_LABELS: Readonly<Record<string, string>> = {
  'muho.managed': '',
  'muho.mission': '',
  'muho.node': '',
  'muho.parent': '',
  'muho.space': '',
  'muho.tag': '',
  'muho.ownership': '',
};

/** Removes all `muho.*` management labels from an hc terminal while leaving Herdr labels untouched. */
export async function stripMuhoLabels(hc: HcClient, address: string): Promise<void> {
  await hc.terminalLabel(address, { ...MUHO_DETACH_LABELS });
}

/**
 * Builds canonical Muho labels for an hc-core terminal (see 02-hc-bridge-and-reconcile.md §2).
 *
 * When `forLabelUpdate` is true and `node.parent` is null, emits `'muho.parent': ''` so
 * `hc terminal.label` removes any stale `muho.parent` label. On initial `terminal.run`,
 * omits empty `muho.parent` to avoid passing empty label values.
 *
 * For adopted terminals (`node.ownership === 'adopted'` or `preserveHerdrLabels: true`),
 * omits `where` and `herdr.*` so the existing Herdr App Space/Tab placement is never disrupted.
 */
export function buildManagedLabels(
  missionId: string,
  node: NodeConfig,
  options?: {
    forLabelUpdate?: boolean;
    herdrSpaceId?: string;
    preserveHerdrLabels?: boolean;
  },
): Record<string, string> {
  const preserveHerdr = options?.preserveHerdrLabels ?? node.ownership === 'adopted';
  const herdrSpaceId = preserveHerdr ? undefined : options?.herdrSpaceId;
  const labels: Record<string, string> = {
    'muho.managed': '1',
    'muho.mission': missionId,
    'muho.node': node.id,
    'muho.space': node.hc.space,
    'muho.tag': node.hc.tag,
  };
  if (node.ownership === 'adopted') {
    labels['muho.ownership'] = 'adopted';
  }
  if (!preserveHerdr) {
    labels.where = herdrSpaceId
      ? `${node.hc.space} / ${node.hc.tag}`
      : `${node.hc.space} / ${node.hc.tag}:${node.id}`;
  }
  if (herdrSpaceId) {
    labels['herdr.space'] = herdrSpaceId;
    if (!options?.forLabelUpdate) {
      labels['herdr.seen'] = '0';
      const tabHash = createHash('sha256')
        .update(`muho:${missionId}:${node.id}`)
        .digest('hex')
        .slice(0, 32);
      labels['herdr.tab'] = `tb${tabHash}`;
    }
  }
  if (node.parent) {
    labels['muho.parent'] = node.parent;
  } else if (options?.forLabelUpdate) {
    labels['muho.parent'] = '';
  }
  return labels;
}

/**
 * Orders nodes topologically (parents before children) while preserving sibling order.
 * Also accounts for `workspace.inherit_from` dependencies so parent workspaces resolve first.
 */
export function topologicalSortNodes(nodes: NodeConfig[]): NodeConfig[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: NodeConfig[] = [];

  const visit = (node: NodeConfig) => {
    if (visited.has(node.id)) return;
    if (visiting.has(node.id)) {
      throw new Error(`Cycle detected in mission node hierarchy involving "${node.id}"`);
    }
    visiting.add(node.id);
    if (node.parent && byId.has(node.parent)) {
      visit(byId.get(node.parent) as NodeConfig);
    }
    if (
      node.workspace.inherit_from &&
      node.workspace.inherit_from !== node.parent &&
      byId.has(node.workspace.inherit_from)
    ) {
      visit(byId.get(node.workspace.inherit_from) as NodeConfig);
    }
    visiting.delete(node.id);
    visited.add(node.id);
    ordered.push(node);
  };

  for (const node of nodes) {
    visit(node);
  }
  return ordered;
}

/**
 * Pure six-state Topology Reconciler (see docs/architecture/02-hc-bridge-and-reconcile.md).
 * Crucial invariants:
 * - Nodes on offline machines (needs_login / unreachable) are classified as `machine_offline`,
 *   NEVER `stopped`, so Reconciler never spawns duplicate remote nodes.
 * - Live terminals take precedence over historical finished terminals carrying the same `muho.node`.
 */
export function computeReconcilePlan(
  missionId: string,
  desiredNodes: NodeConfig[],
  observedTerminals: HcTerminal[],
  machines: HcMachine[],
): ReconcileEntry[] {
  const machineMap = new Map(machines.map((m) => [m.name, m]));
  const terminalByAddr = new Map(observedTerminals.map((t) => [t.address, t]));
  const liveTerminalByNodeId = new Map<string, HcTerminal>();
  const duplicateLiveTerminals: HcTerminal[] = [];
  const finishedTerminalByNodeId = new Map<string, HcTerminal>();

  for (const t of observedTerminals) {
    if (t.labels['muho.mission'] === missionId && t.labels['muho.node']) {
      if (t.state === 'live') {
        if (liveTerminalByNodeId.has(t.labels['muho.node'])) {
          duplicateLiveTerminals.push(t);
        } else {
          liveTerminalByNodeId.set(t.labels['muho.node'], t);
        }
      } else if (!finishedTerminalByNodeId.has(t.labels['muho.node'])) {
        finishedTerminalByNodeId.set(t.labels['muho.node'], t);
      }
    }
  }

  const results: ReconcileEntry[] = [];
  const desiredIds = new Set(desiredNodes.map((n) => n.id));
  const claimedLiveAddresses = new Set<string>();

  for (const node of desiredNodes) {
    if (node.hc.machine !== 'local') {
      const m = machineMap.get(node.hc.machine);
      if (m?.state !== 'connected') {
        const stateText = m ? m.state : 'unknown';
        results.push({
          nodeId: node.id,
          state: 'machine_offline',
          hcAddress: node.hc.address,
          action: 'prompt_login',
          detail:
            m?.state === 'connecting'
              ? `Machine "${node.hc.machine}" is still connecting; waiting before reconcile`
              : `Machine "${node.hc.machine}" is ${stateText}; run \`hc machine login ${node.hc.machine}\``,
        });
        continue;
      }
    }

    const addrMatch = node.hc.address ? terminalByAddr.get(node.hc.address) : undefined;
    if (
      addrMatch?.state === 'live' &&
      addrMatch.labels['muho.mission'] &&
      addrMatch.labels['muho.mission'] !== missionId
    ) {
      results.push({
        nodeId: node.id,
        state: 'drifted',
        hcAddress: addrMatch.address,
        action: 'cold_restart',
        detail: `Terminal ${addrMatch.address} is already managed by mission "${addrMatch.labels['muho.mission']}" (node "${addrMatch.labels['muho.node'] ?? '?'}")`,
      });
      continue;
    }

    const matched =
      (addrMatch?.state === 'live' ? addrMatch : undefined) ??
      liveTerminalByNodeId.get(node.id) ??
      addrMatch ??
      (node.hc.address ? finishedTerminalByNodeId.get(node.id) : undefined);

    if (!matched) {
      if (node.ownership === 'adopted') {
        results.push({
          nodeId: node.id,
          state: 'stopped',
          hcAddress: node.hc.address,
          action: 'none',
          detail: `Adopted terminal ${node.hc.address ?? '(unknown)'} is no longer present in hc-core; detach from mission or recreate as a managed node`,
        });
        continue;
      }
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
      if (node.ownership === 'adopted') {
        results.push({
          nodeId: node.id,
          state: 'stopped',
          hcAddress: matched.address,
          action: 'none',
          detail: `Adopted terminal ${matched.address} exited; detach from mission or recreate as a managed node`,
        });
        continue;
      }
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

    claimedLiveAddresses.add(matched.address);

    // Cold drift check: machine mismatch (e.g. local vs remote prefix)
    const observedMachine = matched.address.includes('/')
      ? matched.address.slice(0, matched.address.indexOf('/'))
      : 'local';
    if (observedMachine !== node.hc.machine) {
      results.push({
        nodeId: node.id,
        state: 'drifted',
        hcAddress: matched.address,
        action: 'cold_restart',
        detail: `Machine drifted (${observedMachine} -> ${node.hc.machine}); user-confirmed restart required`,
      });
      continue;
    }

    const expectedParent = node.parent ?? '';
    const labelDrift =
      matched.labels['muho.mission'] !== missionId ||
      matched.labels['muho.node'] !== node.id ||
      (matched.labels['muho.parent'] ?? '') !== expectedParent ||
      matched.labels['muho.space'] !== node.hc.space ||
      matched.labels['muho.tag'] !== node.hc.tag ||
      (node.ownership === 'adopted' && matched.labels['muho.ownership'] !== 'adopted');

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

  for (const t of [...observedTerminals, ...duplicateLiveTerminals]) {
    if (t.state === 'live' && t.labels['muho.mission'] === missionId) {
      const nid = t.labels['muho.node'] ?? t.address;
      if (!desiredIds.has(nid) || !claimedLiveAddresses.has(t.address)) {
        if (!results.some((r) => r.state === 'orphaned' && r.hcAddress === t.address)) {
          results.push({
            nodeId: desiredIds.has(nid) ? `${nid}#dup(${t.address})` : nid,
            state: 'orphaned',
            hcAddress: t.address,
            action: 'adopt_or_kill',
            detail: `Live terminal ${t.address} belongs to mission "${missionId}" but is unclaimed by mission.yaml`,
          });
        }
      }
    }
  }

  return results;
}

async function fetchObservedTerminals(
  hc: HcClient,
  missionId: string,
  nodes: NodeConfig[],
  offlineMachines: Set<string>,
): Promise<HcTerminal[]> {
  const byAddr = new Map<string, HcTerminal>();
  const listed = await hc.terminalList({
    all: true,
    labels: { 'muho.mission': missionId },
  });
  for (const t of listed) {
    byAddr.set(t.address, t);
  }
  for (const node of nodes) {
    if (node.hc.machine !== 'local' && offlineMachines.has(node.hc.machine)) continue;
    if (node.hc.address && !byAddr.has(node.hc.address)) {
      try {
        const direct = await hc.terminalGet(node.hc.address);
        byAddr.set(direct.address, direct);
      } catch {
        // Address no longer exists in hc-core; will classify as missing
      }
    }
  }
  return Array.from(byAddr.values());
}

function defaultResolveLaunch(ctx: {
  missionId: string;
  node: NodeConfig;
  action: 'spawn' | 'resume';
  effectiveWorkspacePath: string;
}): ReconcileLaunchSpec {
  const adapter = ctx.node.agent ? getHarnessAdapter(ctx.node.agent.client) : new TerminalAdapter();
  const launchCtx = {
    missionId: ctx.missionId,
    node: ctx.node,
    effectiveWorkspacePath: ctx.effectiveWorkspacePath,
    nodeToken: '',
    developerInstructions: '',
  };
  const assets = { remoteBinDir: '$HOME/.muho/bin' };
  const built =
    ctx.action === 'resume' && ctx.node.agent?.session_id
      ? adapter.buildResumeArgv(launchCtx, ctx.node.agent.session_id, assets)
      : adapter.buildLaunchArgv(launchCtx, assets);
  return {
    argv: built.argv.length > 0 ? built.argv : undefined,
    cwd: ctx.effectiveWorkspacePath,
    env: built.env,
  };
}

/**
 * Live Topology Reconciler executor: compares desired Mission nodes against live `hc-core`
 * state and converges non-destructively in parent-before-child topological order.
 */
export async function reconcileMission(
  options: ReconcileMissionOptions,
): Promise<ReconcileMissionResult> {
  const {
    missionId,
    desiredNodes,
    hc,
    dryRun = false,
    respawnStopped = false,
    resolveLaunch = defaultResolveLaunch,
  } = options;

  const sortedNodes = topologicalSortNodes(desiredNodes);
  const machinesBefore = await hc.machineList();
  const offlineMachinesBefore = new Set(
    machinesBefore.filter((m) => m.state !== 'connected').map((m) => m.name),
  );
  const observedBefore = await fetchObservedTerminals(
    hc,
    missionId,
    sortedNodes,
    offlineMachinesBefore,
  );
  const before = computeReconcilePlan(missionId, sortedNodes, observedBefore, machinesBefore);

  // Resolve effective workspaces using live parent cwds when not explicitly provided
  const liveCwdByNodeId = new Map<string, string>();
  for (const t of observedBefore) {
    if (t.state === 'live' && t.labels['muho.mission'] === missionId && t.labels['muho.node']) {
      liveCwdByNodeId.set(t.labels['muho.node'], t.cwd);
    }
  }
  const effectiveWorkspaces: Record<string, string> = { ...(options.effectiveWorkspaces ?? {}) };
  for (const node of sortedNodes) {
    if (!effectiveWorkspaces[node.id]) {
      const inherited = node.workspace.inherit_from
        ? (effectiveWorkspaces[node.workspace.inherit_from] ??
          liveCwdByNodeId.get(node.workspace.inherit_from))
        : undefined;
      effectiveWorkspaces[node.id] =
        inherited ?? liveCwdByNodeId.get(node.id) ?? node.workspace.path;
    }
  }

  if (dryRun) {
    return {
      before,
      applied: [],
      after: before,
      updatedNodes: desiredNodes.map((n) => ({ ...n, hc: { ...n.hc } })),
      effectiveWorkspaces,
    };
  }

  const planByNodeId = new Map(before.map((e) => [e.nodeId, e]));
  const addressByNodeId = new Map<string, string>();
  for (const entry of before) {
    if ((entry.state === 'synced' || entry.state === 'drifted') && entry.hcAddress) {
      addressByNodeId.set(entry.nodeId, entry.hcAddress);
    }
  }

  const applied: ReconcileAppliedAction[] = [];

  for (const node of sortedNodes) {
    const entry = planByNodeId.get(node.id);
    if (!entry) continue;

    const effectiveWorkspacePath = effectiveWorkspaces[node.id] ?? node.workspace.path;

    if (entry.state === 'drifted' && entry.action === 'hot_label' && entry.hcAddress) {
      await hc.terminalLabel(
        entry.hcAddress,
        buildManagedLabels(missionId, node, {
          forLabelUpdate: true,
          herdrSpaceId: options.herdrSpaceByName?.[node.hc.space],
        }),
      );
      addressByNodeId.set(node.id, entry.hcAddress);
      applied.push({
        nodeId: node.id,
        action: 'hot_label',
        hcAddress: entry.hcAddress,
        effectiveWorkspacePath,
      });
      continue;
    }

    const shouldSpawn =
      entry.state === 'missing' ||
      (entry.state === 'stopped' && respawnStopped && entry.action !== 'none');
    if (!shouldSpawn) continue;

    const action: 'spawn' | 'resume' = entry.state === 'stopped' && node.agent ? 'resume' : 'spawn';
    const launch = await resolveLaunch({
      missionId,
      node,
      action,
      effectiveWorkspacePath,
    });

    const parentAddress = node.parent ? addressByNodeId.get(node.parent) : undefined;
    const spawned = await hc.terminalRun({
      on: node.hc.machine !== 'local' ? node.hc.machine : undefined,
      name: launch.name,
      cwd: launch.cwd ?? effectiveWorkspacePath,
      argv: launch.argv,
      line: launch.line,
      env: launch.env,
      labels: buildManagedLabels(missionId, node, {
        herdrSpaceId: options.herdrSpaceByName?.[node.hc.space],
      }),
      parent: parentAddress,
      no_notify: true,
      outlive_parent: true,
      keep: true,
      display: launch.display,
      size: launch.size,
    });

    addressByNodeId.set(node.id, spawned.address);

    if (options.herdrSync && node.ownership !== 'adopted') {
      const tabName =
        node.hc.tag && node.hc.tag !== node.id ? `${node.hc.tag}:${node.id}` : node.id;
      const synced = await options.herdrSync
        .syncTerminalToHerdrSpace({
          machine: node.hc.machine,
          spaceName: node.hc.space,
          existingSpaceId: options.herdrSpaceByName?.[node.hc.space],
          tabName,
          cwd: launch.cwd ?? effectiveWorkspacePath,
          address: spawned.address,
          previousAddress: entry.hcAddress,
        })
        .catch(() => null);
      if (synced && options.herdrSpaceByName) {
        options.herdrSpaceByName[node.hc.space] = synced.spaceId;
      }
    }

    applied.push({
      nodeId: node.id,
      action,
      hcAddress: spawned.address,
      effectiveWorkspacePath,
    });
  }

  const updatedNodes = desiredNodes.map((n) => ({
    ...n,
    hc: {
      ...n.hc,
      address: addressByNodeId.get(n.id) ?? n.hc.address,
    },
  }));

  const machinesAfter = await hc.machineList();
  const offlineMachinesAfter = new Set(
    machinesAfter.filter((m) => m.state !== 'connected').map((m) => m.name),
  );
  const observedAfter = await fetchObservedTerminals(
    hc,
    missionId,
    updatedNodes,
    offlineMachinesAfter,
  );
  const after = computeReconcilePlan(
    missionId,
    topologicalSortNodes(updatedNodes),
    observedAfter,
    machinesAfter,
  );

  return {
    before,
    applied,
    after,
    updatedNodes,
    effectiveWorkspaces,
  };
}
