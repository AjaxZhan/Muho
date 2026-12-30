export type SplitDirection = 'horizontal' | 'vertical';
export type SplitSide = 'left' | 'right' | 'up' | 'down';

export type PaneContent =
  | { kind: 'topology' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'files' }
  | { kind: 'activity' }
  | { kind: 'picker' };

export interface PaneLeaf {
  type: 'leaf';
  id: string;
  content: PaneContent;
}

export interface PaneSplit {
  type: 'split';
  id: string;
  direction: SplitDirection;
  /** Fraction of the first child along `direction` (clamped to 0.15..0.85). */
  ratio: number;
  first: PaneLayoutNode;
  second: PaneLayoutNode;
}

export type PaneLayoutNode = PaneLeaf | PaneSplit;

export interface LayoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PositionedLeaf {
  leaf: PaneLeaf;
  rect: LayoutRect;
}

export interface PositionedDivider {
  splitId: string;
  direction: SplitDirection;
  parentRect: LayoutRect;
  /** Position along the split axis in normalized [0..1] root coordinates. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MAX_SPLIT_LEAVES = 8;
export const MAX_NODE_TABS = 3;
export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;

let paneIdSeq = 0;

export function nextPaneId(prefix: 'leaf' | 'split' = 'leaf'): string {
  paneIdSeq += 1;
  return `${prefix}-${paneIdSeq}`;
}

export function createInitialLayout(content: PaneContent = { kind: 'topology' }): PaneLeaf {
  return {
    type: 'leaf',
    id: 'leaf-root',
    content,
  };
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}

export function collectLeaves(node: PaneLayoutNode): PaneLeaf[] {
  if (node.type === 'leaf') return [node];
  return [...collectLeaves(node.first), ...collectLeaves(node.second)];
}

export function countLeaves(node: PaneLayoutNode): number {
  if (node.type === 'leaf') return 1;
  return countLeaves(node.first) + countLeaves(node.second);
}

export function findLeafById(node: PaneLayoutNode, leafId: string): PaneLeaf | null {
  if (node.type === 'leaf') return node.id === leafId ? node : null;
  return findLeafById(node.first, leafId) ?? findLeafById(node.second, leafId);
}

export function findLeafByContent(
  node: PaneLayoutNode,
  predicate: (content: PaneContent) => boolean,
): PaneLeaf | null {
  if (node.type === 'leaf') return predicate(node.content) ? node : null;
  return findLeafByContent(node.first, predicate) ?? findLeafByContent(node.second, predicate);
}

export function findLeafByNodeId(node: PaneLayoutNode, nodeId: string): PaneLeaf | null {
  return findLeafByContent(node, (c) => c.kind === 'node' && c.nodeId === nodeId);
}

export function getVisibleNodeIds(node: PaneLayoutNode): Set<string> {
  const ids = new Set<string>();
  for (const leaf of collectLeaves(node)) {
    if (leaf.content.kind === 'node' && leaf.content.nodeId) {
      ids.add(leaf.content.nodeId);
    }
  }
  return ids;
}

/** Protect the new layout, then keep recent background terminals in their original tab order. */
export function nextNodeTabs(
  previous: string[],
  visible: Set<string>,
  recent: string[],
  adopted: string[] = [],
): string[] {
  const tabs = new Set([...previous, ...adopted, ...visible]);
  const keep = new Set(visible);
  for (const id of [...adopted, ...recent, ...previous.slice().reverse()]) {
    if (keep.size >= MAX_NODE_TABS) break;
    if (tabs.has(id)) keep.add(id);
  }
  return [...tabs].filter(id => keep.has(id));
}

export function isSameContent(a: PaneContent, b: PaneContent): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'node' && b.kind === 'node') return a.nodeId === b.nodeId;
  return a.kind !== 'picker';
}

export function computeLayoutGeometry(
  root: PaneLayoutNode,
  bounds: LayoutRect = { x: 0, y: 0, w: 1, h: 1 },
): { leaves: PositionedLeaf[]; dividers: PositionedDivider[] } {
  const leaves: PositionedLeaf[] = [];
  const dividers: PositionedDivider[] = [];

  const walk = (node: PaneLayoutNode, rect: LayoutRect) => {
    if (node.type === 'leaf') {
      leaves.push({ leaf: node, rect });
      return;
    }
    const r = clampSplitRatio(node.ratio);
    if (node.direction === 'horizontal') {
      const firstW = rect.w * r;
      const secondW = rect.w - firstW;
      const firstRect: LayoutRect = { x: rect.x, y: rect.y, w: firstW, h: rect.h };
      const secondRect: LayoutRect = { x: rect.x + firstW, y: rect.y, w: secondW, h: rect.h };
      dividers.push({
        splitId: node.id,
        direction: 'horizontal',
        parentRect: rect,
        x: rect.x + firstW,
        y: rect.y,
        w: 0,
        h: rect.h,
      });
      walk(node.first, firstRect);
      walk(node.second, secondRect);
    } else {
      const firstH = rect.h * r;
      const secondH = rect.h - firstH;
      const firstRect: LayoutRect = { x: rect.x, y: rect.y, w: rect.w, h: firstH };
      const secondRect: LayoutRect = { x: rect.x, y: rect.y + firstH, w: rect.w, h: secondH };
      dividers.push({
        splitId: node.id,
        direction: 'vertical',
        parentRect: rect,
        x: rect.x,
        y: rect.y + firstH,
        w: rect.w,
        h: 0,
      });
      walk(node.first, firstRect);
      walk(node.second, secondRect);
    }
  };

  walk(root, bounds);
  return { leaves, dividers };
}

/**
 * Splits `targetLeafId` in `side` direction with `newContent`.
 * Enforces uniqueness: if `newContent` (node/files/activity/topology) is already open in another leaf,
 * removes that previous leaf first before inserting the new split (unless it's the target itself).
 */
export function splitLeaf(
  root: PaneLayoutNode,
  targetLeafId: string,
  side: SplitSide,
  newContent: PaneContent,
  ratio = 0.5,
): { root: PaneLayoutNode; newLeafId: string } | null {
  if (countLeaves(root) >= MAX_SPLIT_LEAVES) return null;

  let workingRoot = root;
  const target = findLeafById(workingRoot, targetLeafId);
  if (!target) return null;

  if (newContent.kind !== 'picker') {
    const duplicate = findLeafByContent(workingRoot, (c) => isSameContent(c, newContent));
    if (duplicate) {
      if (duplicate.id === targetLeafId) {
        // Cannot duplicate the exact same content into a split beside itself.
        return null;
      }
      const closed = closeLeaf(workingRoot, duplicate.id);
      if (closed) {
        workingRoot = closed.root;
      }
    }
  }

  if (!findLeafById(workingRoot, targetLeafId)) return null;

  const newLeaf: PaneLeaf = {
    type: 'leaf',
    id: nextPaneId('leaf'),
    content: newContent,
  };
  const direction: SplitDirection =
    side === 'left' || side === 'right' ? 'horizontal' : 'vertical';
  const putNewFirst = side === 'left' || side === 'up';
  const clampedRatio = clampSplitRatio(ratio);

  const insert = (node: PaneLayoutNode): PaneLayoutNode => {
    if (node.type === 'leaf') {
      if (node.id !== targetLeafId) return node;
      return {
        type: 'split',
        id: nextPaneId('split'),
        direction,
        ratio: putNewFirst ? clampSplitRatio(1 - clampedRatio) : clampedRatio,
        first: putNewFirst ? newLeaf : node,
        second: putNewFirst ? node : newLeaf,
      };
    }
    const nextFirst = insert(node.first);
    if (nextFirst !== node.first) return { ...node, first: nextFirst };
    const nextSecond = insert(node.second);
    if (nextSecond !== node.second) return { ...node, second: nextSecond };
    return node;
  };

  return { root: insert(workingRoot), newLeafId: newLeaf.id };
}

/**
 * Removes `targetLeafId` from the tree and promotes its surviving sibling.
 * Returns null if `targetLeafId` is the sole root leaf or not found.
 */
export function closeLeaf(
  root: PaneLayoutNode,
  targetLeafId: string,
): { root: PaneLayoutNode; nextFocusLeafId: string } | null {
  if (root.type === 'leaf') return null;

  let promotedSubtree: PaneLayoutNode | null = null;

  const remove = (node: PaneLayoutNode): PaneLayoutNode | null => {
    if (node.type === 'leaf') {
      return node.id === targetLeafId ? null : node;
    }
    if (node.first.type === 'leaf' && node.first.id === targetLeafId) {
      promotedSubtree = node.second;
      return node.second;
    }
    if (node.second.type === 'leaf' && node.second.id === targetLeafId) {
      promotedSubtree = node.first;
      return node.first;
    }
    const nextFirst = remove(node.first);
    if (nextFirst !== node.first && nextFirst !== null) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = remove(node.second);
    if (nextSecond !== node.second && nextSecond !== null) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  const nextRoot = remove(root);
  if (!nextRoot || nextRoot === root) return null;

  const fallbackLeaf =
    (promotedSubtree ? collectLeaves(promotedSubtree)[0] : undefined) ??
    collectLeaves(nextRoot)[0];
  if (!fallbackLeaf) return null;

  return { root: nextRoot, nextFocusLeafId: fallbackLeaf.id };
}

/**
 * Replaces the content of `targetLeafId`. If `nextContent` already exists in another leaf,
 * swaps the contents of the two leaves so no unique pane (node/files/activity) is ever duplicated.
 */
export function setLeafContent(
  root: PaneLayoutNode,
  targetLeafId: string,
  nextContent: PaneContent,
): PaneLayoutNode {
  const target = findLeafById(root, targetLeafId);
  if (!target) return root;
  if (isSameContent(target.content, nextContent)) return root;

  const duplicate =
    nextContent.kind !== 'picker'
      ? findLeafByContent(root, (c) => isSameContent(c, nextContent))
      : null;

  const mapLeaves = (node: PaneLayoutNode): PaneLayoutNode => {
    if (node.type === 'leaf') {
      if (node.id === targetLeafId) return { ...node, content: nextContent };
      if (duplicate && node.id === duplicate.id) return { ...node, content: target.content };
      return node;
    }
    const first = mapLeaves(node.first);
    const second = mapLeaves(node.second);
    if (first === node.first && second === node.second) return node;
    return { ...node, first, second };
  };

  return mapLeaves(root);
}

export function swapTwoLeaves(
  root: PaneLayoutNode,
  leafIdA: string,
  leafIdB: string,
): PaneLayoutNode {
  if (leafIdA === leafIdB) return root;
  const a = findLeafById(root, leafIdA);
  const b = findLeafById(root, leafIdB);
  if (!a || !b) return root;

  const mapLeaves = (node: PaneLayoutNode): PaneLayoutNode => {
    if (node.type === 'leaf') {
      if (node.id === leafIdA) return { ...node, content: b.content };
      if (node.id === leafIdB) return { ...node, content: a.content };
      return node;
    }
    const first = mapLeaves(node.first);
    const second = mapLeaves(node.second);
    if (first === node.first && second === node.second) return node;
    return { ...node, first, second };
  };
  return mapLeaves(root);
}

export function updateSplitRatio(
  root: PaneLayoutNode,
  splitId: string,
  nextRatio: number,
): PaneLayoutNode {
  const clamped = clampSplitRatio(nextRatio);
  const update = (node: PaneLayoutNode): PaneLayoutNode => {
    if (node.type === 'leaf') return node;
    if (node.id === splitId) {
      if (Math.abs(node.ratio - clamped) < 0.0005) return node;
      return { ...node, ratio: clamped };
    }
    const first = update(node.first);
    if (first !== node.first) return { ...node, first };
    const second = update(node.second);
    if (second !== node.second) return { ...node, second };
    return node;
  };
  return update(root);
}

function axisWeight(node: PaneLayoutNode, direction: SplitDirection): number {
  if (node.type === 'leaf') return 1;
  if (node.direction === direction) {
    return axisWeight(node.first, direction) + axisWeight(node.second, direction);
  }
  return Math.max(axisWeight(node.first, direction), axisWeight(node.second, direction));
}

/**
 * Balances all split ratios in the tree proportionally along each split's axis
 * (e.g. 3 side-by-side columns become exact 1/3, 1/3, 1/3).
 */
export function equalizeSplits(root: PaneLayoutNode): PaneLayoutNode {
  if (root.type === 'leaf') return root;
  const first = equalizeSplits(root.first);
  const second = equalizeSplits(root.second);
  const w1 = axisWeight(first, root.direction);
  const w2 = axisWeight(second, root.direction);
  const ratio = clampSplitRatio(w1 / Math.max(1, w1 + w2));
  return { ...root, ratio, first, second };
}

/**
 * Removes any node leaves whose `nodeId` is no longer in `validNodeIds`.
 * Collapses split branches cleanly; if the sole root leaf was deleted, resets it to `topology`.
 */
export function pruneInvalidNodeLeaves(
  root: PaneLayoutNode,
  validNodeIds: Set<string>,
): PaneLayoutNode {
  let current = root;
  const invalidIds = collectLeaves(current)
    .filter((leaf) => leaf.content.kind === 'node' && !validNodeIds.has(leaf.content.nodeId))
    .map((leaf) => leaf.id);

  for (const leafId of invalidIds) {
    if (current.type === 'leaf') {
      return { ...current, content: { kind: 'topology' } };
    }
    const closed = closeLeaf(current, leafId);
    if (closed) {
      current = closed.root;
    }
  }
  return current;
}

/**
 * Spatial directional focus navigation matching Herdr / Ghostty / iTerm2 geometry:
 * picks the closest pane in `side` direction that overlaps along the perpendicular axis.
 */
export function findAdjacentLeaf(
  root: PaneLayoutNode,
  focusedLeafId: string,
  side: SplitSide,
): string | null {
  const { leaves } = computeLayoutGeometry(root);
  const current = leaves.find((entry) => entry.leaf.id === focusedLeafId);
  if (!current || leaves.length <= 1) return null;

  const r = current.rect;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const EPS = 0.002;

  let bestId: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const candidate of leaves) {
    if (candidate.leaf.id === focusedLeafId) continue;
    const c = candidate.rect;
    const ccx = c.x + c.w / 2;
    const ccy = c.y + c.h / 2;

    if (side === 'right') {
      if (c.x + EPS < r.x + r.w - EPS) continue;
      const overlap = Math.min(r.y + r.h, c.y + c.h) - Math.max(r.y, c.y);
      if (overlap <= EPS) continue;
      const primaryDist = Math.max(0, c.x - (r.x + r.w));
      const secondaryDist = Math.abs(ccy - cy);
      const score = primaryDist * 10 + secondaryDist;
      if (score < bestScore) {
        bestScore = score;
        bestId = candidate.leaf.id;
      }
    } else if (side === 'left') {
      if (c.x + c.w - EPS > r.x + EPS) continue;
      const overlap = Math.min(r.y + r.h, c.y + c.h) - Math.max(r.y, c.y);
      if (overlap <= EPS) continue;
      const primaryDist = Math.max(0, r.x - (c.x + c.w));
      const secondaryDist = Math.abs(ccy - cy);
      const score = primaryDist * 10 + secondaryDist;
      if (score < bestScore) {
        bestScore = score;
        bestId = candidate.leaf.id;
      }
    } else if (side === 'down') {
      if (c.y + EPS < r.y + r.h - EPS) continue;
      const overlap = Math.min(r.x + r.w, c.x + c.w) - Math.max(r.x, c.x);
      if (overlap <= EPS) continue;
      const primaryDist = Math.max(0, c.y - (r.y + r.h));
      const secondaryDist = Math.abs(ccx - cx);
      const score = primaryDist * 10 + secondaryDist;
      if (score < bestScore) {
        bestScore = score;
        bestId = candidate.leaf.id;
      }
    } else if (side === 'up') {
      if (c.y + c.h - EPS > r.y + EPS) continue;
      const overlap = Math.min(r.x + r.w, c.x + c.w) - Math.max(r.x, c.x);
      if (overlap <= EPS) continue;
      const primaryDist = Math.max(0, r.y - (c.y + c.h));
      const secondaryDist = Math.abs(ccx - cx);
      const score = primaryDist * 10 + secondaryDist;
      if (score < bestScore) {
        bestScore = score;
        bestId = candidate.leaf.id;
      }
    }
  }

  return bestId;
}

export function cycleLeaf(
  root: PaneLayoutNode,
  focusedLeafId: string,
  delta: 1 | -1,
): string | null {
  const { leaves } = computeLayoutGeometry(root);
  if (leaves.length <= 1) return null;
  // Deterministic visual reading order: top-to-bottom, left-to-right
  const ordered = [...leaves].sort((a, b) => {
    if (Math.abs(a.rect.y - b.rect.y) > 0.01) return a.rect.y - b.rect.y;
    return a.rect.x - b.rect.x;
  });
  const idx = ordered.findIndex((item) => item.leaf.id === focusedLeafId);
  const start = idx === -1 ? 0 : idx;
  const next = ordered[(start + delta + ordered.length) % ordered.length];
  return next?.leaf.id ?? null;
}
