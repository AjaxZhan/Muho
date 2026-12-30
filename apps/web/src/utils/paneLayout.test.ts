import { describe, expect, test } from 'bun:test';
import {
  closeLeaf,
  collectLeaves,
  computeLayoutGeometry,
  createInitialLayout,
  cycleLeaf,
  equalizeSplits,
  findAdjacentLeaf,
  nextNodeTabs,
  pruneInvalidNodeLeaves,
  setLeafContent,
  splitLeaf,
  swapTwoLeaves,
  updateSplitRatio,
} from './paneLayout';

test('a fourth tab evicts the least recently used background terminal without reordering tabs', () => {
  const previous = ['a', 'b', 'c'];
  const recent = ['a', 'c', 'closed', 'b'];
  expect(nextNodeTabs(previous, new Set(['a']), recent)).toEqual(previous);
  expect(nextNodeTabs(previous, new Set(['d']), recent)).toEqual(['a', 'c', 'd']);
  expect(nextNodeTabs(previous, new Set(['b', 'd']), recent)).toEqual(['a', 'b', 'd']);
});

test('batch adoption keeps visible splits and the first new terminals within the tab limit', () => {
  const adopted = ['a', 'b', 'c', 'd'];
  expect(nextNodeTabs([], new Set(['a']), [], adopted)).toEqual(['a', 'b', 'c']);
  expect(nextNodeTabs(['x', 'y'], new Set(['x', 'a']), ['y'], adopted)).toEqual(['x', 'a', 'b']);
});

describe('paneLayout binary split tree engine', () => {
  test('splits right, down, left, up into exact non-overlapping rects and navigates spatially', () => {
    const root = createInitialLayout({ kind: 'node', nodeId: 'a' });
    // Split right: [a | b]
    const s1 = splitLeaf(root, root.id, 'right', { kind: 'node', nodeId: 'b' });
    expect(s1).not.toBeNull();
    // Split right pane down: [a | (b / c)]
    const s2 = splitLeaf(s1!.root, s1!.newLeafId, 'down', { kind: 'files' });
    expect(s2).not.toBeNull();
    // Split left pane up: [(d / a) | (b / files)]
    const s3 = splitLeaf(s2!.root, root.id, 'up', { kind: 'node', nodeId: 'd' });
    expect(s3).not.toBeNull();

    const { leaves, dividers } = computeLayoutGeometry(s3!.root);
    expect(leaves).toHaveLength(4);
    expect(dividers).toHaveLength(3);

    const byId = new Map(leaves.map((l) => [l.leaf.id, l.rect]));
    expect(byId.get(s3!.newLeafId)).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 }); // d (top-left)
    expect(byId.get(root.id)).toEqual({ x: 0, y: 0.5, w: 0.5, h: 0.5 }); // a (bottom-left)
    expect(byId.get(s1!.newLeafId)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 }); // b (top-right)
    expect(byId.get(s2!.newLeafId)).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }); // files (bottom-right)

    // Spatial navigation across 2x2 grid
    expect(findAdjacentLeaf(s3!.root, s3!.newLeafId, 'right')).toBe(s1!.newLeafId);
    expect(findAdjacentLeaf(s3!.root, s3!.newLeafId, 'down')).toBe(root.id);
    expect(findAdjacentLeaf(s3!.root, root.id, 'up')).toBe(s3!.newLeafId);
    expect(findAdjacentLeaf(s3!.root, root.id, 'right')).toBe(s2!.newLeafId);
    expect(findAdjacentLeaf(s3!.root, s2!.newLeafId, 'left')).toBe(root.id);
    expect(findAdjacentLeaf(s3!.root, s2!.newLeafId, 'up')).toBe(s1!.newLeafId);
    expect(findAdjacentLeaf(s3!.root, s2!.newLeafId, 'right')).toBeNull();

    // Reading-order cycle
    expect(cycleLeaf(s3!.root, s3!.newLeafId, 1)).toBe(s1!.newLeafId);
    expect(cycleLeaf(s3!.root, s1!.newLeafId, 1)).toBe(root.id);
    expect(cycleLeaf(s3!.root, root.id, 1)).toBe(s2!.newLeafId);
    expect(cycleLeaf(s3!.root, s2!.newLeafId, 1)).toBe(s3!.newLeafId);
    expect(cycleLeaf(s3!.root, s3!.newLeafId, -1)).toBe(s2!.newLeafId);
  });

  test('enforces uniqueness when splitting or replacing with an already-visible node', () => {
    const root = createInitialLayout({ kind: 'node', nodeId: 'a' });
    const s1 = splitLeaf(root, root.id, 'right', { kind: 'node', nodeId: 'b' })!;

    // Splitting a leaf beside itself with the same node returns null
    expect(splitLeaf(s1.root, root.id, 'down', { kind: 'node', nodeId: 'a' })).toBeNull();

    // Replacing left leaf with right leaf's node swaps them instead of duplicating
    const swapped = setLeafContent(s1.root, root.id, { kind: 'node', nodeId: 'b' });
    const leaves = collectLeaves(swapped);
    expect(leaves.map((l) => l.content)).toEqual([
      { kind: 'node', nodeId: 'b' },
      { kind: 'node', nodeId: 'a' },
    ]);

    // Explicit swap
    const swappedBack = swapTwoLeaves(swapped, root.id, s1.newLeafId);
    expect(collectLeaves(swappedBack).map((l) => l.content)).toEqual([
      { kind: 'node', nodeId: 'a' },
      { kind: 'node', nodeId: 'b' },
    ]);
  });

  test('equalizes 3-column horizontal splits to exact 1/3 each and clamps manual ratio updates', () => {
    const root = createInitialLayout({ kind: 'node', nodeId: 'a' });
    const s1 = splitLeaf(root, root.id, 'right', { kind: 'node', nodeId: 'b' })!;
    const s2 = splitLeaf(s1.root, s1.newLeafId, 'right', { kind: 'node', nodeId: 'c' })!;

    const equalized = equalizeSplits(s2.root);
    const { leaves, dividers } = computeLayoutGeometry(equalized);
    for (const item of leaves) {
      expect(item.rect.w).toBeCloseTo(1 / 3, 4);
    }

    const resized = updateSplitRatio(equalized, dividers[0]!.splitId, 0.99);
    const { leaves: after } = computeLayoutGeometry(resized);
    expect(after[0]!.rect.w).toBeCloseTo(0.85, 4);
  });

  test('closes leaves and prunes deleted nodes cleanly without leaving empty branches', () => {
    const root = createInitialLayout({ kind: 'node', nodeId: 'a' });
    const s1 = splitLeaf(root, root.id, 'right', { kind: 'node', nodeId: 'b' })!;
    const s2 = splitLeaf(s1.root, s1.newLeafId, 'down', { kind: 'node', nodeId: 'c' })!;

    const pruned = pruneInvalidNodeLeaves(s2.root, new Set(['a', 'c']));
    expect(collectLeaves(pruned).map((l) => l.content)).toEqual([
      { kind: 'node', nodeId: 'a' },
      { kind: 'node', nodeId: 'c' },
    ]);

    const closed = closeLeaf(pruned, root.id)!;
    expect(closed.root.type).toBe('leaf');
    expect(closed.root.type === 'leaf' && closed.root.content).toEqual({ kind: 'node', nodeId: 'c' });

    // Pruning the last remaining node resets to topology
    const fallback = pruneInvalidNodeLeaves(closed.root, new Set());
    expect(fallback.type === 'leaf' && fallback.content).toEqual({ kind: 'topology' });
  });
});
