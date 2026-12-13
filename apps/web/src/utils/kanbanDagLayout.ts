import { KanbanCard, KanbanStatus } from '../types/muho';

export type DagDirection = 'LR' | 'TB';

export type DagSemanticStatus =
  | 'done'
  | 'review'
  | 'running'
  | 'ready'
  | 'blocked'
  | 'backlog';

export interface DagNodeMeta {
  id: string;
  semanticStatus: DagSemanticStatus;
  layer: number;
  isolated: boolean;
  validDeps: string[];
  missingDeps: string[];
  dependents: string[];
  depDoneCount: number;
  depTotalCount: number;
}

export interface DagSummaryCounts {
  total: number;
  done: number;
  review: number;
  running: number;
  ready: number;
  blocked: number;
  backlog: number;
}

export interface DagLayoutResult {
  positions: Record<string, { x: number; y: number }>;
  metaById: Record<string, DagNodeMeta>;
  layerCount: number;
  connectedCount: number;
  isolatedCount: number;
  summary: DagSummaryCounts;
  criticalNodeIds: Set<string>;
  criticalEdgeIds: Set<string>;
  criticalLength: number;
}

export interface DagRelatedChain {
  ancestors: Set<string>;
  descendants: Set<string>;
  relatedNodes: Set<string>;
  relatedEdges: Set<string>;
}

export const DAG_CARD_WIDTH = 276;
export const DAG_CARD_HEIGHT = 104;

const PRIORITY_RANK: Record<'P0' | 'P1' | 'P2', number> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

const STATUS_RANK: Record<KanbanStatus, number> = {
  running: 0,
  review: 1,
  todo: 2,
  backlog: 3,
  done: 4,
};

export function dagEdgeId(sourceId: string, targetId: string): string {
  return `dep:${sourceId}->${targetId}`;
}

export function classifyCardSemanticStatus(
  card: KanbanCard,
  statusById: Map<string, KanbanStatus>,
): DagSemanticStatus {
  if (card.status === 'done') return 'done';
  if (card.status === 'review') return 'review';
  if (card.status === 'running') return 'running';
  if (card.status === 'backlog') return 'backlog';
  const deps = card.dependsOn ?? [];
  const allSatisfied = deps.every((depId) => {
    const depStatus = statusById.get(depId);
    // Missing external references do not falsely mark a card ready
    return depStatus === 'done';
  });
  return allSatisfied ? 'ready' : 'blocked';
}

/**
 * Returns true if adding `newDepId` to `targetCardId.dependsOn`
 * (i.e. directed edge `newDepId -> targetCardId`) would introduce a cycle.
 */
export function wouldCreateCycle(
  cards: KanbanCard[],
  targetCardId: string,
  newDepId: string,
): boolean {
  if (targetCardId === newDepId) return true;
  const depsMap = new Map<string, string[]>();
  for (const c of cards) {
    depsMap.set(c.id, [...(c.dependsOn ?? [])]);
  }
  const existing = depsMap.get(targetCardId) ?? [];
  if (!existing.includes(newDepId)) {
    depsMap.set(targetCardId, [...existing, newDepId]);
  }

  // Starting from newDepId, walk upstream via dependsOn; if we can reach targetCardId, it's a cycle.
  const visited = new Set<string>();
  const stack: string[] = [newDepId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === targetCardId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const nextDep of depsMap.get(cur) ?? []) {
      if (!visited.has(nextDep)) {
        stack.push(nextDep);
      }
    }
  }
  return false;
}

/**
 * Computes all upstream ancestors and downstream descendants for a focused node.
 */
export function getRelatedChain(
  focusCardId: string,
  metaById: Record<string, DagNodeMeta>,
): DagRelatedChain {
  const ancestors = new Set<string>();
  const descendants = new Set<string>();
  const relatedEdges = new Set<string>();

  if (!metaById[focusCardId]) {
    return {
      ancestors,
      descendants,
      relatedNodes: new Set(),
      relatedEdges,
    };
  }

  // Walk upstream (prerequisites)
  const upStack: string[] = [focusCardId];
  while (upStack.length > 0) {
    const cur = upStack.pop()!;
    const meta = metaById[cur];
    if (!meta) continue;
    for (const depId of meta.validDeps) {
      relatedEdges.add(dagEdgeId(depId, cur));
      if (!ancestors.has(depId) && depId !== focusCardId) {
        ancestors.add(depId);
        upStack.push(depId);
      }
    }
  }

  // Walk downstream (dependents)
  const downStack: string[] = [focusCardId];
  while (downStack.length > 0) {
    const cur = downStack.pop()!;
    const meta = metaById[cur];
    if (!meta) continue;
    for (const childId of meta.dependents) {
      relatedEdges.add(dagEdgeId(cur, childId));
      if (!descendants.has(childId) && childId !== focusCardId) {
        descendants.add(childId);
        downStack.push(childId);
      }
    }
  }

  const relatedNodes = new Set<string>([focusCardId, ...ancestors, ...descendants]);
  return { ancestors, descendants, relatedNodes, relatedEdges };
}

/**
 * Deterministic layered DAG layout tailored for general-purpose multi-agent Kanban graphs:
 * - Topological longest-path layering (cycle-safe fallback)
 * - Multi-pass barycenter crossing reduction
 * - Clean separation of connected DAG vs. isolated cards
 * - Critical path computation over incomplete tasks
 */
export function computeKanbanDagLayout(
  cards: KanbanCard[],
  direction: DagDirection = 'LR',
): DagLayoutResult {
  const cardById = new Map<string, KanbanCard>();
  const statusById = new Map<string, KanbanStatus>();
  for (const c of cards) {
    cardById.set(c.id, c);
    statusById.set(c.id, c.status);
  }

  const validDepsMap = new Map<string, string[]>();
  const missingDepsMap = new Map<string, string[]>();
  const dependentsMap = new Map<string, string[]>();

  for (const c of cards) {
    dependentsMap.set(c.id, []);
  }

  for (const c of cards) {
    const valid: string[] = [];
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const dep of c.dependsOn ?? []) {
      const depId = dep.trim();
      if (!depId || depId === c.id || seen.has(depId)) continue;
      seen.add(depId);
      if (cardById.has(depId)) {
        valid.push(depId);
        dependentsMap.get(depId)!.push(c.id);
      } else {
        missing.push(depId);
      }
    }
    validDepsMap.set(c.id, valid);
    missingDepsMap.set(c.id, missing);
  }

  const connectedIds: string[] = [];
  const isolatedIds: string[] = [];
  for (const c of cards) {
    const hasDeps = (validDepsMap.get(c.id)?.length ?? 0) > 0;
    const hasDependents = (dependentsMap.get(c.id)?.length ?? 0) > 0;
    if (hasDeps || hasDependents) {
      connectedIds.push(c.id);
    } else {
      isolatedIds.push(c.id);
    }
  }

  // Kahn's topological sort on connected nodes (defensive against manual YAML cycles)
  const inDegree = new Map<string, number>();
  for (const id of connectedIds) {
    inDegree.set(id, validDepsMap.get(id)?.length ?? 0);
  }

  const compareCardsStable = (aId: string, bId: string): number => {
    const a = cardById.get(aId)!;
    const b = cardById.get(bId)!;
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    const sDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (sDiff !== 0) return sDiff;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  };

  const queue: string[] = connectedIds
    .filter((id) => (inDegree.get(id) ?? 0) === 0)
    .sort(compareCardsStable);

  const topoOrder: string[] = [];
  const visitedTopo = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visitedTopo.has(cur)) continue;
    visitedTopo.add(cur);
    topoOrder.push(cur);

    const children = [...(dependentsMap.get(cur) ?? [])].sort(compareCardsStable);
    for (const child of children) {
      const nextDeg = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, nextDeg);
      if (nextDeg <= 0 && !visitedTopo.has(child)) {
        queue.push(child);
      }
    }
  }

  // Append any remaining nodes if a cycle existed in hand-edited files
  for (const id of connectedIds) {
    if (!visitedTopo.has(id)) {
      topoOrder.push(id);
    }
  }

  // Longest-path layering
  const layerOf = new Map<string, number>();
  let maxLayer = -1;
  for (const id of topoOrder) {
    let layer = 0;
    for (const depId of validDepsMap.get(id) ?? []) {
      const depLayer = layerOf.get(depId);
      if (depLayer !== undefined && depLayer + 1 > layer) {
        layer = depLayer + 1;
      }
    }
    layerOf.set(id, layer);
    if (layer > maxLayer) maxLayer = layer;
  }

  const layerCount = maxLayer >= 0 ? maxLayer + 1 : 0;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const id of topoOrder) {
    layers[layerOf.get(id) ?? 0]?.push(id);
  }

  // Initial sort inside each layer: group nodes that have downstream dependents together
  // so long chains stay grouped and pure leaf nodes pack neatly below.
  for (const layerNodes of layers) {
    layerNodes.sort((aId, bId) => {
      const aOut = dependentsMap.get(aId)?.length ?? 0;
      const bOut = dependentsMap.get(bId)?.length ?? 0;
      if ((aOut > 0) !== (bOut > 0)) return aOut > 0 ? -1 : 1;
      if (aOut !== bOut) return bOut - aOut;
      return compareCardsStable(aId, bId);
    });
  }

  // Multi-pass barycenter crossing reduction (forward + backward sweeps)
  if (layerCount > 1) {
    const indexInLayer = () => {
      const idx = new Map<string, number>();
      for (const layerNodes of layers) {
        layerNodes.forEach((id, i) => idx.set(id, i));
      }
      return idx;
    };

    for (let pass = 0; pass < 4; pass += 1) {
      // Forward pass: order layer L by average index of upstream parents
      let idxMap = indexInLayer();
      for (let l = 1; l < layerCount; l += 1) {
        const layer = layers[l];
        if (!layer) continue;
        const scores = new Map<string, number>();
        layer.forEach((id, origIdx) => {
          const parents = validDepsMap.get(id) ?? [];
          if (parents.length === 0) {
            scores.set(id, origIdx);
          } else {
            const sum = parents.reduce((acc, p) => acc + (idxMap.get(p) ?? origIdx), 0);
            scores.set(id, sum / parents.length);
          }
        });
        layer.sort((a, b) => {
          const diff = (scores.get(a) ?? 0) - (scores.get(b) ?? 0);
          if (Math.abs(diff) > 0.001) return diff;
          return compareCardsStable(a, b);
        });
        idxMap = indexInLayer();
      }

      // Backward pass: order layer L by average index of downstream children
      for (let l = layerCount - 2; l >= 0; l -= 1) {
        const layer = layers[l];
        if (!layer) continue;
        const scores = new Map<string, number>();
        layer.forEach((id, origIdx) => {
          const children = dependentsMap.get(id) ?? [];
          if (children.length === 0) {
            // Keep leaf siblings clustered cleanly after connected siblings
            scores.set(id, 10_000 + origIdx);
          } else {
            const sum = children.reduce((acc, ch) => acc + (idxMap.get(ch) ?? origIdx), 0);
            scores.set(id, sum / children.length);
          }
        });
        layer.sort((a, b) => {
          const diff = (scores.get(a) ?? 0) - (scores.get(b) ?? 0);
          if (Math.abs(diff) > 0.001) return diff;
          return compareCardsStable(a, b);
        });
        idxMap = indexInLayer();
      }
    }
  }

  // Assign coordinates
  const positions: Record<string, { x: number; y: number }> = {};
  const START_X = 36;
  const START_Y = 36;
  let connectedMaxY = START_Y;

  if (direction === 'LR') {
    const COL_GAP = 104;
    const ROW_GAP = 22;
    const maxNodesInLayer = layers.reduce((m, arr) => Math.max(m, arr.length), 0);
    const totalHeight =
      maxNodesInLayer > 0
        ? maxNodesInLayer * DAG_CARD_HEIGHT + (maxNodesInLayer - 1) * ROW_GAP
        : 0;

    layers.forEach((layerNodes, l) => {
      const layerHeight =
        layerNodes.length * DAG_CARD_HEIGHT + Math.max(0, layerNodes.length - 1) * ROW_GAP;
      const offsetY = START_Y + Math.max(0, (totalHeight - layerHeight) / 2);
      const x = START_X + l * (DAG_CARD_WIDTH + COL_GAP);
      layerNodes.forEach((id, i) => {
        const y = Math.round(offsetY + i * (DAG_CARD_HEIGHT + ROW_GAP));
        positions[id] = { x, y };
        if (y + DAG_CARD_HEIGHT > connectedMaxY) {
          connectedMaxY = y + DAG_CARD_HEIGHT;
        }
      });
    });
  } else {
    const COL_GAP = 28;
    const ROW_GAP = 84;
    const maxNodesInLayer = layers.reduce((m, arr) => Math.max(m, arr.length), 0);
    const totalWidth =
      maxNodesInLayer > 0
        ? maxNodesInLayer * DAG_CARD_WIDTH + (maxNodesInLayer - 1) * COL_GAP
        : 0;

    layers.forEach((layerNodes, l) => {
      const layerWidth =
        layerNodes.length * DAG_CARD_WIDTH + Math.max(0, layerNodes.length - 1) * COL_GAP;
      const offsetX = START_X + Math.max(0, (totalWidth - layerWidth) / 2);
      const y = START_Y + l * (DAG_CARD_HEIGHT + ROW_GAP);
      layerNodes.forEach((id, i) => {
        const x = Math.round(offsetX + i * (DAG_CARD_WIDTH + COL_GAP));
        positions[id] = { x, y };
        if (y + DAG_CARD_HEIGHT > connectedMaxY) {
          connectedMaxY = y + DAG_CARD_HEIGHT;
        }
      });
    });
  }

  // Place isolated cards in a compact grid below the connected DAG
  const sortedIsolated = [...isolatedIds].sort(compareCardsStable);
  if (sortedIsolated.length > 0) {
    const ISO_COLS = Math.min(4, Math.max(1, sortedIsolated.length));
    const ISO_COL_GAP = 24;
    const ISO_ROW_GAP = 20;
    const baseY = connectedIds.length > 0 ? connectedMaxY + 76 : START_Y;
    sortedIsolated.forEach((id, idx) => {
      const col = idx % ISO_COLS;
      const row = Math.floor(idx / ISO_COLS);
      positions[id] = {
        x: START_X + col * (DAG_CARD_WIDTH + ISO_COL_GAP),
        y: baseY + row * (DAG_CARD_HEIGHT + ISO_ROW_GAP),
      };
    });
  }

  // Build metadata & summary counts
  const metaById: Record<string, DagNodeMeta> = {};
  const summary: DagSummaryCounts = {
    total: cards.length,
    done: 0,
    review: 0,
    running: 0,
    ready: 0,
    blocked: 0,
    backlog: 0,
  };

  for (const c of cards) {
    const validDeps = validDepsMap.get(c.id) ?? [];
    const missingDeps = missingDepsMap.get(c.id) ?? [];
    const dependents = dependentsMap.get(c.id) ?? [];
    const semanticStatus = classifyCardSemanticStatus(c, statusById);
    summary[semanticStatus] += 1;

    const depDoneCount = validDeps.filter((depId) => statusById.get(depId) === 'done').length;
    metaById[c.id] = {
      id: c.id,
      semanticStatus,
      layer: layerOf.get(c.id) ?? -1,
      isolated: validDeps.length === 0 && dependents.length === 0,
      validDeps,
      missingDeps,
      dependents,
      depDoneCount,
      depTotalCount: validDeps.length + missingDeps.length,
    };
  }

  // Critical path across incomplete (non-done) connected nodes
  const bestLen = new Map<string, number>();
  const bestPrev = new Map<string, string | null>();
  let endNodeId: string | null = null;
  let criticalLength = 0;

  for (const id of topoOrder) {
    const card = cardById.get(id)!;
    if (card.status === 'done') continue;
    let curBest = 1;
    let curPrev: string | null = null;
    for (const depId of validDepsMap.get(id) ?? []) {
      const prevLen = bestLen.get(depId);
      if (prevLen !== undefined && prevLen + 1 > curBest) {
        curBest = prevLen + 1;
        curPrev = depId;
      }
    }
    bestLen.set(id, curBest);
    bestPrev.set(id, curPrev);
    if (curBest > criticalLength) {
      criticalLength = curBest;
      endNodeId = id;
    }
  }

  const criticalNodeIds = new Set<string>();
  const criticalEdgeIds = new Set<string>();
  if (criticalLength >= 2 && endNodeId) {
    let cursor: string | null = endNodeId;
    while (cursor) {
      criticalNodeIds.add(cursor);
      const prev: string | null = bestPrev.get(cursor) ?? null;
      if (prev) {
        criticalEdgeIds.add(dagEdgeId(prev, cursor));
      }
      cursor = prev;
    }
  } else {
    criticalLength = 0;
  }

  return {
    positions,
    metaById,
    layerCount,
    connectedCount: connectedIds.length,
    isolatedCount: isolatedIds.length,
    summary,
    criticalNodeIds,
    criticalEdgeIds,
    criticalLength,
  };
}
