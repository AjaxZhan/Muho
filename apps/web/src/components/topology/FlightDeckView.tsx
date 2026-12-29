import { tr, getLocale } from '../../i18n';
import { useMemo, useState } from 'react';
import { ArrowUpRight, GitFork, Grid2X2, Layers, Server } from 'lucide-react';
import { getNodeDisplayStatus, type MuhoNode, nodeDisplayName } from '../../types/muho';
import { shortHost, STATUS_DOT_META, StatusDot } from '../StatusBadge';
import { groupBranches } from './forest';
import {
  NodeIcon,
  NodeState,
  nodeTitle,
  ToolButton,
  TopologyFooter,
  TopologyToolbar,
  type TopologyViewProps,
} from './TopologyView';

function groupNodes(nodes: MuhoNode[], byMachine: boolean) {
  if (byMachine) {
    const machines = new Map<string, MuhoNode[]>();
    for (const node of nodes) {
      const machine = node.hc.machine || 'local';
      const items = machines.get(machine) ?? [];
      items.push(node);
      machines.set(machine, items);
    }
    return Array.from(machines, ([key, items]) => ({
      key,
      title: shortHost(key),
      items,
      icon: Server,
    }));
  }

  const { center, branches } = groupBranches(nodes);
  const leads = branches.map((branch) => branch.lead);
  return [
    {
      key: 'roots',
      title: center && leads.length ? tr('根节点与直属节点') : tr('根节点'),
      items: center ? [center, ...leads] : leads,
      icon: Layers,
    },
    ...branches
      .filter((branch) => branch.members.length)
      .map(({ lead, members }) => ({
        key: `branch-${lead.id}`,
        title: nodeDisplayName(lead),
        items: members,
        icon: GitFork,
      })),
  ];
}

export function FlightDeckView({
  mission,
  selectedNodeId,
  onOpenNodeTab,
  onOpenSpawnModal,
  onChangeView,
  onOverview,
}: TopologyViewProps) {
  const [byMachine, setByMachine] = useState(false);
  const [matrix, setMatrix] = useState(false);
  const groups = useMemo(() => groupNodes(mission.nodes, byMachine), [mission.nodes, byMachine, getLocale()]);

  return (
    <>
      <TopologyToolbar
        onOverview={onOverview}
        view="deck"
        onChangeView={onChangeView}
        onOpenSpawnModal={onOpenSpawnModal}
      >
        <ToolButton
          label={tr('按层级')}
          icon={Layers}
          active={!byMachine}
          onClick={() => setByMachine(false)}
        >
          <span className="hidden @[640px]:inline">{tr('按层级')}</span>
        </ToolButton>
        <ToolButton
          label={tr('按机器')}
          icon={Server}
          active={byMachine}
          onClick={() => setByMachine(true)}
        >
          <span className="hidden @[640px]:inline">{tr('按机器')}</span>
        </ToolButton>
        <ToolButton
          label={tr('热力矩阵')}
          icon={Grid2X2}
          active={matrix}
          onClick={() => setMatrix(!matrix)}
        >
          <span className="hidden @[640px]:inline">{tr('热力矩阵')}</span>
        </ToolButton>
      </TopologyToolbar>
      <div className="@container flex-1 overflow-y-auto px-4 pb-6">
        {groups.map(({ key, title, icon: Icon, items }) => (
          <section key={key} className="mx-auto max-w-5xl pt-5">
            <h3 className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold text-primary">
              <Icon size={15} className="shrink-0 text-secondary" />
              <span className="truncate">{title}</span>
              <span className="font-normal tabular-nums text-muted">{items.length}</span>
              <span className="ml-auto shrink-0 text-[12px] font-normal tabular-nums text-secondary">
                {tr('已完成')} {items.filter((node) => node.status === 'done').length} / {items.length}
              </span>
            </h3>
            <div
              className={
                matrix
                  ? 'flex flex-wrap gap-1.5'
                  : 'grid gap-3 @[540px]:grid-cols-2 @[820px]:grid-cols-3'
              }
            >
              {items.map((node) => {
                const selected = node.id === selectedNodeId;
                const description = node.statusReason || node.agent?.role || node.description;
                const props = {
                  type: 'button' as const,
                  title: nodeTitle(node),
                  'aria-label': nodeTitle(node),
                  'aria-current': selected,
                  onClick: () => onOpenNodeTab(node.id),
                };
                const border = selected
                  ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                  : 'border-strong hover:border-[var(--text-muted)]';
                if (matrix) {
                  const meta = STATUS_DOT_META[node.status] ?? STATUS_DOT_META.idle;
                  return (
                    <button
                      key={node.id}
                      {...props}
                      className={`relative flex size-9 cursor-pointer items-center justify-center rounded-md border ${border}`}
                    >
                      <span className={`absolute inset-0 rounded-[5px] opacity-15 ${meta.color}`} />
                      <StatusDot status={getNodeDisplayStatus(node)} />
                    </button>
                  );
                }
                return (
                  <button
                    key={node.id}
                    {...props}
                    className={`group flex min-w-0 cursor-pointer flex-col gap-3 rounded-xl border bg-surface p-4 text-left shadow-2xs transition-colors ${border}`}
                  >
                    <span className="flex w-full items-center gap-2.5">
                      <NodeIcon node={node} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold text-primary">
                          {nodeDisplayName(node)}
                        </span>
                        <span className="block truncate text-[12px] text-secondary">
                          {node.agent?.client ?? tr('终端')} · {shortHost(node.hc.machine)}
                        </span>
                      </span>
                      <NodeState status={getNodeDisplayStatus(node)} />
                    </span>
                    <span className="flex w-full items-center justify-between gap-2 text-[12px] text-secondary">
                      <span className="truncate">{description || node.hc.tag}</span>
                      <ArrowUpRight
                        size={14}
                        className="shrink-0 text-muted group-hover:text-primary"
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <TopologyFooter nodes={mission.nodes} />
    </>
  );
}
