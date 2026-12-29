import { tr } from '../../i18n';
import { useMemo, useState } from 'react';
import { ArrowLeft, Boxes, Crosshair, Layers, Maximize2, Search, Server, X } from 'lucide-react';
import { getNodeDisplayStatus, nodeDisplayName, type NodeStatus } from '../../types/muho';
import { NodeAppIcon } from '../NodeAppIcon';
import { swarmGroups } from './forest';
import { SwarmList } from './SwarmList';
import { SwarmMap } from './SwarmMap';
import {
  needsAttention,
  NodeState,
  nodeTitle,
  statusLabels,
  orderedStatuses,
  statusCounts,
  stateFill,
  ToolButton,
  TopologyToolbar,
  type TopologyViewMode,
  type TopologyViewProps,
} from './TopologyView';

interface SwarmProps extends TopologyViewProps {
  width: number;
  view: TopologyViewMode;
  onFullView: () => void;
}

export function SwarmView({
  width,
  view,
  mission,
  selectedNodeId,
  onOpenNodeTab,
  onChangeView,
  onOpenSpawnModal,
  onFullView,
}: SwarmProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<NodeStatus | 'alerts' | null>(null);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [byMachine, setByMachine] = useState(false);
  const matrix = view === 'deck';
  const { center, groups } = useMemo(
    () => swarmGroups(mission.nodes, matrix && byMachine),
    [mission.nodes, matrix, byMachine],
  );
  const group = groups.find((item) => item.key === groupKey);
  const scope = group?.nodes ?? mission.nodes;
  const search = query.trim().toLowerCase();
  const nodes = useMemo(
    () =>
      search
        ? scope.filter((node) =>
            [
              node.id,
              node.name,
              node.hc.machine,
              node.agent?.client,
              node.agent?.role,
              node.description,
            ].some((value) => value?.toLowerCase().includes(search)),
          )
        : scope,
    [scope, search],
  );
  const alerts = nodes.filter(needsAttention).length;
  const counts = statusCounts(nodes);
  const visible =
    filter === 'alerts'
      ? nodes.filter(needsAttention)
      : filter
        ? nodes.filter((node) => node.status === filter)
        : nodes;
  const results = Boolean(group || search || filter);
  const showRoot = center && !results && view !== 'tree';
  const connected =
    showRoot &&
    !matrix &&
    groups.length >= 2 &&
    groups.length <= 10 &&
    groups.every((item) => item.nodes.length <= 48) &&
    width >= Math.ceil(groups.length / 2) * 160 + 48;
  const rootButton = showRoot && (
    <button
      type="button"
      onClick={() => onOpenNodeTab(center.id)}
      title={nodeTitle(center)}
      aria-label={nodeTitle(center)}
      aria-current={center.id === selectedNodeId}
      className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-lg text-[13px] font-medium text-primary hover:bg-elevated ${
        connected ? 'max-w-[60%] border border-strong bg-surface px-3 py-2 shadow-xs' : 'px-1 py-1'
      } ${selectedNodeId === center.id ? 'ring-1 ring-[var(--accent)]' : ''}`}
    >
      <NodeAppIcon node={center} className="size-5" />
      <span className="truncate">{nodeDisplayName(center)}</span>
      <NodeState status={getNodeDisplayStatus(center)} />
    </button>
  );
  const filterName = filter === 'alerts' ? tr('异常') : filter && statusLabels[filter];

  function clear() {
    setGroupKey(null);
    setQuery('');
    setFilter(null);
  }

  function changeView(mode: TopologyViewMode) {
    setGroupKey(null);
    onChangeView(mode);
  }

  return (
    <>
      <TopologyToolbar view={view} onChangeView={changeView} onOpenSpawnModal={onOpenSpawnModal}>
        {matrix && (
          <ToolButton
            icon={byMachine ? Layers : Server}
            label={byMachine ? tr('按层级') : tr('按机器')}
            onClick={() => {
              setByMachine(!byMachine);
              setGroupKey(null);
            }}
          >
            <span className="hidden @[640px]:inline">{byMachine ? tr('按层级') : tr('按机器')}</span>
          </ToolButton>
        )}
        {(alerts > 0 || filter === 'alerts') && (
          <ToolButton
            icon={Crosshair}
            label={tr('异常聚焦')}
            active={filter === 'alerts'}
            onClick={() => setFilter(filter === 'alerts' ? null : 'alerts')}
          >
            <span className="hidden @[540px]:inline">{tr('异常聚焦')}</span>
            {alerts}
          </ToolButton>
        )}
        <ToolButton icon={Maximize2} label={matrix ? tr('详细卡片') : tr('完整画布')} onClick={onFullView}>
          <span className="hidden @[700px]:inline">{matrix ? tr('详细卡片') : tr('完整画布')}</span>
        </ToolButton>
      </TopologyToolbar>
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-semibold text-primary">
            {results ? (
              <>
                <ToolButton label={tr('返回全部节点')} icon={ArrowLeft} onClick={clear} />
                <span className="truncate">
                  {[group?.title, filterName].filter(Boolean).join(' · ') || tr('搜索结果')}
                </span>
              </>
            ) : showRoot && !connected ? (
              rootButton
            ) : (
              <>
                <Boxes size={16} className="shrink-0 text-secondary" />
                <span className="truncate">{mission.name || mission.id}</span>
              </>
            )}
            <span className="shrink-0 border-l border-strong pl-2 text-[12px] font-normal tabular-nums text-secondary">
              {visible.length} {tr('个节点')}
            </span>
          </div>
          <div className="flex h-8 w-full items-center gap-2 rounded-lg border border-strong bg-surface px-2 text-[12px] focus-within:border-[var(--text-muted)] @[480px]:w-[195px]">
            <Search size={14} className="shrink-0 text-muted" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery('');
              }}
              aria-label={tr('搜索节点')}
              placeholder={tr('搜索节点、机器或角色')}
              className="min-w-0 flex-1 bg-transparent text-primary outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label={tr('清空搜索')}
                className="cursor-pointer text-secondary"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
        <div
          key={JSON.stringify([view, groupKey, search, filter, byMachine])}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {!visible.length ? (
            <div className="m-auto flex flex-col items-center gap-2 text-[13px] text-secondary">
              {tr('没有匹配的节点')}
              <button
                type="button"
                className="cursor-pointer text-primary underline"
                onClick={clear}
              >
                {tr('清除筛选')}
              </button>
            </div>
          ) : results || view === 'tree' ? (
            <SwarmList
              tree={!results}
              nodes={visible}
              selectedNodeId={selectedNodeId}
              onOpenNodeTab={onOpenNodeTab}
            />
          ) : (
            <SwarmMap
              hub={connected && rootButton}
              groups={groups}
              matrix={matrix}
              selectedNodeId={selectedNodeId}
              onOpenNodeTab={onOpenNodeTab}
              onGroup={setGroupKey}
            />
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-hairline px-3 py-2">
          {orderedStatuses.map(
            (status) =>
              (counts.has(status) || status === filter) && (
                <button
                  type="button"
                  key={status}
                  aria-pressed={status === filter}
                  onClick={() => setFilter(filter === status ? null : status)}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-secondary hover:bg-elevated ${filter === status ? 'bg-elevated' : ''}`}
                >
                  <span className={`size-2 rounded-full ${stateFill[status]}`} />
                  {statusLabels[status]}
                  <span className="font-medium tabular-nums text-primary">
                    {counts.get(status) ?? 0}
                  </span>
                </button>
              ),
          )}
        </div>
      </div>
    </>
  );
}
