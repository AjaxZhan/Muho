import { expect, test } from 'bun:test';
import { nodeDropResolver } from './nodeTree';

const nodes = [
  { id: 'a', parent: null },
  { id: 'b', parent: null },
  { id: 'child', parent: 'a' },
  { id: 'leaf', parent: 'child' },
];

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
