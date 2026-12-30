import type { MuhoNode } from '../types/muho';

type NodeLink = Pick<MuhoNode, 'id' | 'parent'>;

function groupChildren<T extends NodeLink>(nodes: T[]) {
  const children = new Map<string, T[]>();
  for (const node of nodes) {
    if (!node.parent) continue;
    const group = children.get(node.parent) ?? [];
    group.push(node);
    children.set(node.parent, group);
  }
  return children;
}

// Include the node itself. Always use the full Mission, even when rows are hidden.
export function collectDescendants(rootId: string, nodes: NodeLink[]): Set<string> {
  const children = groupChildren(nodes);
  const blocked = new Set([rootId]);
  // Set iteration visits newly added children once, even with cyclic input.
  for (const id of blocked) {
    for (const child of children.get(id) ?? []) blocked.add(child.id);
  }
  return blocked;
}

export function parentChoices<T extends NodeLink>(nodes: T[], editingId?: string) {
  const visited = editingId ? collectDescendants(editingId, nodes) : new Set<string>();
  const ids = new Set(nodes.map(node => node.id));
  const children = groupChildren(nodes);
  const choices: { node: T; depth: number; path: string }[] = [];
  function visit(node: T, depth: number, parentPath: string) {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const path = parentPath ? `${parentPath} / ${node.id}` : node.id;
    choices.push({ node, depth, path });
    for (const child of children.get(node.id) ?? []) visit(child, depth + 1, path);
  }
  for (const node of nodes) {
    if (!node.parent || node.parent === node.id || !ids.has(node.parent)) visit(node, 0, '');
  }
  // A cycle has no root. Keep those nodes selectable exactly once.
  for (const node of nodes) visit(node, 0, '');
  return choices;
}

export type DropPosition = 'before' | 'after' | 'inside' | 'invalid';

export function nodeDropResolver(nodes: NodeLink[], sourceId: string, allowReparent: boolean) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const source = byId.get(sourceId);
  const blocked = collectDescendants(sourceId, nodes);

  // A null target is the Mission heading. Only sibling edges promise an exact order.
  return (targetId: string | null, fraction: number): DropPosition | null => {
    if (!source || sourceId === targetId) return null;
    if (targetId === null) return allowReparent && source.parent ? 'inside' : null;
    const target = byId.get(targetId);
    if (!target) return null;
    if (blocked.has(targetId)) return 'invalid';
    if (allowReparent && fraction >= 0.25 && fraction <= 0.75) {
      return targetId === source.parent ? null : 'inside';
    }
    if (source.parent !== target.parent) return 'invalid';
    return fraction < 0.5 ? 'before' : 'after';
  };
}
