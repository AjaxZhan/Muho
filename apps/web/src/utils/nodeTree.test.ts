import { expect, test } from 'bun:test';
import { nodeDropResolver, parentChoices } from './nodeTree';

const nodes = [
  { id: 'a', parent: null },
  { id: 'b', parent: null },
  { id: 'child', parent: 'a' },
  { id: 'leaf', parent: 'child' },
];

test('parent choices follow the hierarchy and exclude the entire edited subtree', () => {
  const unordered = [{ id: 'leaf', parent: 'child' }, ...nodes.slice(0, 3), { id: 'sibling', parent: 'a' }];
  expect(parentChoices(unordered).map(({ depth, path }) => [depth, path])).toEqual([
    [0, 'a'], [1, 'a / child'], [2, 'a / child / leaf'], [1, 'a / sibling'], [0, 'b'],
  ]);
  expect(parentChoices(unordered, 'child').map(choice => choice.node.id)).toEqual(['a', 'sibling', 'b']);
  expect(parentChoices([])).toEqual([]);
});

test('parent choices recover missing and cyclic parents without repeating nodes', () => {
  const broken = [
    { id: 'a', parent: 'b' }, { id: 'b', parent: 'a' },
    { id: 'orphan', parent: 'gone' }, { id: 'self', parent: 'self' },
  ];
  expect(parentChoices(broken).map(choice => choice.path)).toEqual(['orphan', 'self', 'a', 'a / b']);
  expect(parentChoices(broken, 'a').map(choice => choice.path)).toEqual(['orphan', 'self']);
});

test('the center changes parent while sibling edges still reorder', () => {
  const drop = nodeDropResolver(nodes, 'a', true);
  expect(drop('b', 0.1)).toBe('before');
  expect(drop('b', 0.5)).toBe('inside');
  expect(drop('b', 0.9)).toBe('after');
  expect(drop(null, 0.5)).toBeNull();

  const moveBranch = nodeDropResolver(nodes, 'child', true);
  expect(moveBranch('b', 0.5)).toBe('inside');
  expect(moveBranch('b', 0.1)).toBe('invalid');
  expect(moveBranch(null, 0.5)).toBe('inside');
  expect(moveBranch('a', 0.5)).toBeNull();
});

test('rejects self, hidden descendants and stale targets even when links are cyclic', () => {
  const drop = nodeDropResolver(nodes, 'a', true);
  expect(drop('a', 0.5)).toBeNull();
  expect(drop('leaf', 0.5)).toBe('invalid');
  expect(drop('missing', 0.5)).toBeNull();
  expect(nodeDropResolver(nodes, 'missing', true)('a', 0.5)).toBeNull();
  const cyclic = nodes.map(node => node.id === 'a' ? { ...node, parent: 'leaf' } : node);
  const repair = nodeDropResolver(cyclic, 'a', true);
  expect(repair('leaf', 0.5)).toBe('invalid');
  expect(repair(null, 0.5)).toBe('inside');
});
