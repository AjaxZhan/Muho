import { tr } from '../../i18n';
import { nodeDisplayName, type MuhoNode } from '../../types/muho';

export function buildForest(nodes: MuhoNode[]) {
  const ids = new Set(nodes.map((node) => node.id));
  const roots: MuhoNode[] = [];
  const children = new Map<string, MuhoNode[]>();
  for (const node of nodes) {
    if (!node.parent || node.parent === node.id || !ids.has(node.parent)) {
      roots.push(node);
      continue;
    }
    const siblings = children.get(node.parent) ?? [];
    siblings.push(node);
    children.set(node.parent, siblings);
  }

  const visited = new Set<string>();
  function visit(root: MuhoNode) {
    const queue = [root];
    visited.add(root.id);
    for (const node of queue) {
      const next = (children.get(node.id) ?? []).filter((child) => !visited.has(child.id));
      children.set(node.id, next);
      for (const child of next) {
        visited.add(child.id);
        queue.push(child);
      }
    }
  }
  for (const root of roots) visit(root);
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    roots.push(node);
    visit(node);
  }
  return { roots, children };
}

export function groupBranches(nodes: MuhoNode[]) {
  const { roots, children } = buildForest(nodes);
  const center = roots.length === 1 ? roots[0] : undefined;
  const leads = center ? (children.get(center.id) ?? []) : roots;
  const branches = leads.map((lead) => {
    const members = [...(children.get(lead.id) ?? [])];
    for (const member of members) members.push(...(children.get(member.id) ?? []));
    return { lead, members };
  });
  return { center, branches };
}

export interface NodeGroup {
  key: string;
  title: string;
  nodes: MuhoNode[];
}

export function swarmGroups(nodes: MuhoNode[], byMachine: boolean) {
  const { center, branches } = byMachine
    ? { center: undefined, branches: [] }
    : groupBranches(nodes);
  const groups: NodeGroup[] = [];
  const peers: MuhoNode[] = [];
  if (!byMachine) {
    for (const { lead, members } of branches) {
      if (members.length) {
        groups.push({
          key: 'branch:' + lead.id,
          title: nodeDisplayName(lead),
          nodes: [lead, ...members],
        });
      } else peers.push(lead);
    }
    if (groups.length) {
      if (peers.length)
        groups.push({ key: 'peers', title: center ? tr('其他直属节点') : tr('其他根节点'), nodes: peers });
      return { center, groups };
    }
  }

  const items = byMachine ? nodes : peers;
  const hosts = new Set(items.map((node) => node.hc.machine));
  const useHost = byMachine || hosts.size > 1;
  const buckets = new Map<string, MuhoNode[]>();
  for (const node of items) {
    const label = useHost ? node.hc.machine : (node.agent?.client ?? tr('终端'));
    const bucket = buckets.get(label) ?? [];
    bucket.push(node);
    buckets.set(label, bucket);
  }
  for (const [label, bucket] of buckets) {
    groups.push({
      key: (useHost ? 'host:' : 'client:') + label,
      title: buckets.size === 1 && !useHost ? (center ? tr('直属节点') : tr('全部节点')) : label,
      nodes: bucket,
    });
  }
  return { center: byMachine ? undefined : center, groups };
}
