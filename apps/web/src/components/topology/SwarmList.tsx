import { tr } from '../../i18n';
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { getNodeDisplayStatus, nodeDisplayName, type MuhoNode } from '../../types/muho';
import { NodeAppIcon } from '../NodeAppIcon';
import { shortHost } from '../StatusBadge';
import { buildForest } from './forest';
import {
  NodeState,
  nodeTitle,
  statusLabels,
  orderedStatuses,
  statusCounts,
  stateFill,
  type TopologyViewProps,
} from './TopologyView';

interface ListProps extends Pick<TopologyViewProps, 'selectedNodeId' | 'onOpenNodeTab'> {
  nodes: MuhoNode[];
  tree: boolean;
}

function outline(nodes: MuhoNode[], tree: boolean, toggled: Set<string>) {
  if (!tree) return nodes.map((node) => ({ node, depth: 0, expanded: false, children: [] }));
  const forest = buildForest(nodes);
  const rows: Array<{ node: MuhoNode; depth: number; expanded: boolean; children: MuhoNode[] }> =
    [];
  const visited = new Set<string>();
  function visit(node: MuhoNode, depth: number) {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const children = forest.children.get(node.id) ?? [];
    const expanded = (depth === 0 && forest.roots.length === 1) !== toggled.has(node.id);
    rows.push({ node, depth, expanded, children });
    if (expanded) for (const child of children) visit(child, depth + 1);
  }
  for (const root of forest.roots) visit(root, 0);
  return rows;
}

export function SwarmList({ nodes, tree, selectedNodeId, onOpenNodeTab }: ListProps) {
  const [toggled, setToggled] = useState(new Set<string>());
  const rows = useMemo(() => outline(nodes, tree, toggled), [nodes, tree, toggled]);

  function toggle(id: string) {
    setToggled((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="@container px-3 pb-4">
      {rows.map(({ node, depth, expanded, children }) => {
        const selected = node.id === selectedNodeId;
        const name = nodeDisplayName(node);
        const counts = statusCounts(children);
        const summary = node.statusReason || node.agent?.role || node.description;
        return (
          <div
            key={node.id}
            className={`flex min-w-0 items-center border-b border-hairline hover:bg-rail ${selected ? 'bg-elevated' : ''}`}
            style={{ paddingLeft: `min(${depth * 20}px, 22%)` }}
          >
            {tree &&
              (children.length ? (
                <button
                  type="button"
                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-secondary hover:bg-subtle"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? tr('收起') : tr('展开')} ${name}`}
                  onClick={() => toggle(node.id)}
                >
                  {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
              ) : (
                <span className="w-7 shrink-0" />
              ))}
            <button
              type="button"
              aria-label={nodeTitle(node)}
              title={nodeTitle(node)}
              aria-current={selected}
              onClick={() => onOpenNodeTab(node.id)}
              className="flex h-12 min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-1.5 text-left text-[12px] text-secondary"
            >
              <NodeAppIcon node={node} className="size-[16px]" />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-primary">
                {name}
              </span>
              {children.length ? (
                <span
                  className="flex w-[38%] items-center gap-2"
                  title={Array.from(
                    counts,
                    ([status, count]) => `${statusLabels[status] ?? status} ${count}`,
                  ).join(' · ')}
                >
                  <span className="shrink-0 tabular-nums">{children.length} {tr('个子节点')}</span>
                  <span className="hidden h-[6px] max-w-[124px] flex-1 gap-px overflow-hidden rounded-sm @[520px]:flex">
                    {orderedStatuses.map(
                      (status) =>
                        counts.has(status) && (
                          <span
                            key={status}
                            className={`min-w-[2px] ${stateFill[status] ?? stateFill.idle}`}
                            style={{ flex: counts.get(status) }}
                          />
                        ),
                    )}
                  </span>
                </span>
              ) : (
                <span className="hidden w-[38%] truncate @[460px]:block">{summary}</span>
              )}
              <span className="hidden w-[17%] truncate font-mono-code text-[11px] @[540px]:block">
                {shortHost(node.hc.machine)}
              </span>
              <span className="flex w-[60px] shrink-0 justify-end">
                <NodeState status={getNodeDisplayStatus(node)} />
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
