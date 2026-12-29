import { tr } from '../../i18n';
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { getNodeDisplayStatus, nodeDisplayName, type MuhoNode } from '../../types/muho';
import { shortHost } from '../StatusBadge';
import { needsAttention, NodeState, nodeTitle, stateFill } from './TopologyView';
import type { NodeGroup } from './forest';

function clusterLayout(count: number) {
  const radius = Math.ceil(Math.sqrt(count));
  const points: Array<{ x: number; y: number; distance: number }> = [];
  for (let row = 0; row <= radius; row++) {
    for (let col = -radius; col <= radius; col++) {
      const x = col + ((row + 1 + (count % 2)) % 2) / 2;
      if (row === 0 && x < 0) continue;
      const y = (row * Math.sqrt(3)) / 2;
      points.push({ x, y, distance: x * x + y * y });
    }
  }
  points.sort((first, second) => first.distance - second.distance);
  const chosen = points.slice(0, Math.ceil(count / 2)).flatMap((point) => {
    if (point.distance === 0) return [point];
    return [point, { x: -point.x, y: -point.y }];
  });
  const extent = Math.max(
    0.5,
    ...chosen.map((point) => Math.max(Math.abs(point.x), Math.abs(point.y))),
  );
  const step = Math.max(17, Math.min(22, Math.floor(142 / (extent * 2 + 1))));
  const size = Math.ceil((2 * extent + 1) * step);
  return { chosen, step, size };
}

interface MapProps {
  groups: NodeGroup[];
  hub?: ReactNode;
  matrix: boolean;
  selectedNodeId: string;
  onOpenNodeTab: (id: string) => void;
  onGroup: (key: string) => void;
}

function Group({
  group,
  matrix,
  selectedNodeId,
  onOpenNodeTab,
  onGroup,
  above,
}: Omit<MapProps, 'groups' | 'hub'> & { group: NodeGroup; above?: boolean }) {
  const { nodes, title, key } = group;
  const layout = useMemo(
    () => (matrix ? null : clusterLayout(nodes.length)),
    [nodes.length, matrix],
  );
  const [preview, setPreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const hovered = preview && nodes.find((node) => node.id === preview.id);

  function showPreview(node: MuhoNode, target: HTMLButtonElement) {
    const rect = target.getBoundingClientRect();
    setPreview({ id: node.id, x: rect.left + rect.width / 2, y: rect.top });
  }

  const label = (
    <button
      type="button"
      onClick={() => onGroup(key)}
      title={title}
      className={`group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-primary hover:bg-elevated ${matrix ? 'justify-start' : ''}`}
    >
      <span className="truncate">{title}</span>
      <span className="text-[12px] tabular-nums text-secondary">{nodes.length}</span>
      <ChevronRight size={13} className="shrink-0 text-muted group-hover:text-primary" />
    </button>
  );

  return (
    <section
      className={
        matrix
          ? 'grid items-center border-b border-hairline py-3 last:border-0 @[510px]:grid-cols-[155px_1fr_54px]'
          : 'flex min-w-0 flex-col items-center justify-center gap-1'
      }
    >
      {(matrix || above) && label}
      <div
        className={layout ? 'relative shrink-0' : 'flex flex-wrap px-1'}
        style={layout ? { width: layout.size, height: layout.size } : undefined}
      >
        {nodes.map((node, index) => {
          const point = layout?.chosen[index];
          const selected = node.id === selectedNodeId;
          return (
            <button
              type="button"
              key={node.id}
              aria-label={nodeTitle(node)}
              aria-current={selected}
              onClick={() => onOpenNodeTab(node.id)}
              onMouseEnter={(event) => showPreview(node, event.currentTarget)}
              onMouseLeave={() => setPreview(null)}
              onFocus={(event) => showPreview(node, event.currentTarget)}
              onBlur={() => setPreview(null)}
              className={`group flex cursor-pointer items-center justify-center focus-visible:z-10 ${matrix ? 'size-[24px]' : 'absolute'}`}
              style={
                layout && point
                  ? {
                      left: layout.size / 2 + (point.x - 0.5) * layout.step,
                      top: layout.size / 2 + (point.y - Math.sqrt(3) / 4) * layout.step,
                      width: layout.step,
                      height: (layout.step * Math.sqrt(3)) / 2,
                    }
                  : undefined
              }
            >
              <span
                className={`flex items-center justify-center transition-transform group-hover:scale-125 ${stateFill[node.status] ?? stateFill.idle}
                ${matrix ? 'size-[18px] rounded-[4px]' : 'w-[59%] aspect-square rounded-full'}
                ${selected ? 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-canvas)]' : ''}`}
              >
                {needsAttention(node) && <span className="size-[40%] rounded-full bg-canvas" />}
              </span>
            </button>
          );
        })}
      </div>
      {!matrix && !above && label}
      {matrix && (
        <span
          className="hidden text-right text-[12px] tabular-nums text-secondary @[510px]:block"
          title={tr('已完成节点占比')}
        >
          {Math.round((nodes.filter((node) => node.status === 'done').length * 100) / nodes.length)}
          %
        </span>
      )}
      {hovered && preview && (
        <div
          className="pointer-events-none fixed z-50 w-[220px] rounded-lg border border-strong bg-surface px-3 py-2.5 text-xs shadow-md"
          style={{
            left: `clamp(4px, ${preview.x - 110}px, 100vw - 224px)`,
            top: preview.y > 90 ? preview.y - 74 : preview.y + 30,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-primary">
              {nodeDisplayName(hovered)}
            </span>
            <NodeState status={getNodeDisplayStatus(hovered)} />
          </div>
          <div className="mt-1 truncate text-secondary">
            {hovered.agent?.client ?? tr('终端')} · {shortHost(hovered.hc.machine)}
          </div>
        </div>
      )}
    </section>
  );
}

function BranchLines({ count, above }: { count: number; above: boolean }) {
  return (
    <svg
      viewBox="0 0 1000 38"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`block h-[38px] w-full ${above ? '' : 'rotate-180'}`}
      fill="none"
    >
      {Array.from({ length: count }, (_, index) => {
        const x = ((index + 0.5) * 1000) / count;
        const direction = Math.sign(500 - x);
        return (
          <path
            key={index}
            vectorEffect="non-scaling-stroke"
            stroke="var(--edge-default)"
            d={`M ${x} 1 V 6 Q ${x} 17 ${x + direction * 14} 17 H 500`}
          />
        );
      })}
      <path d="M 500 17 V 38" vectorEffect="non-scaling-stroke" stroke="var(--edge-default)" />
    </svg>
  );
}

export function SwarmMap({ groups, hub, ...props }: MapProps) {
  if (props.matrix) {
    return (
      <div className="px-3">
        <div className="hidden grid-cols-[155px_1fr_54px] border-b border-hairline pb-2 pt-1 text-[11px] text-secondary @[510px]:grid">
          <span className="px-2">{tr('分组')}</span>
          <span className="px-2">{tr('节点状态')}</span>
          <span className="text-right">{tr('已完成')}</span>
        </div>
        {groups.map((group) => (
          <Group key={group.key} {...props} group={group} />
        ))}
      </div>
    );
  }
  if (hub) {
    const columns = Math.ceil(groups.length / 2);
    const upper = groups.slice(0, columns);
    const lower = groups.slice(columns);
    return (
      <div className="my-auto px-4 py-3">
        <div
          className="grid items-end"
          style={{ gridTemplateColumns: `repeat(${upper.length}, minmax(0,1fr))` }}
        >
          {upper.map((group) => (
            <Group key={group.key} {...props} group={group} above />
          ))}
        </div>
        <BranchLines count={upper.length} above />
        <div className="flex justify-center">{hub}</div>
        <BranchLines count={lower.length} above={false} />
        <div
          className="grid items-start"
          style={{ gridTemplateColumns: `repeat(${lower.length}, minmax(0,1fr))` }}
        >
          {lower.map((group) => (
            <Group key={group.key} {...props} group={group} />
          ))}
        </div>
      </div>
    );
  }
  const columns = groups.length === 4 ? 2 : groups.length <= 6 || groups.length === 9 ? 3 : 4;
  return (
    <div className="my-auto flex flex-wrap justify-center gap-y-8 px-2 py-5">
      {groups.map((group) => (
        <div
          key={group.key}
          className="flex justify-center"
          style={{
            flex: `1 0 max(${100 / columns}%, 146px)`,
          }}
        >
          <Group {...props} group={group} />
        </div>
      ))}
    </div>
  );
}
