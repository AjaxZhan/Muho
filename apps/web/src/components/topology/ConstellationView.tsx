import { tr } from '../../i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Boxes, Crosshair } from 'lucide-react';
import { getNodeDisplayStatus, type MuhoNode, nodeDisplayName } from '../../types/muho';
import { shortHost, StatusDot } from '../StatusBadge';
import { NodeAppIcon } from '../NodeAppIcon';
import { groupBranches } from './forest';
import {
  needsAttention,
  NodeIcon,
  NodeState,
  nodeTitle,
  ToolButton,
  TopologyFooter,
  TopologyToolbar,
  type TopologyViewProps,
  ZoomControls,
} from './TopologyView';

const CARD_WIDTH = 184;
const CARD_HEIGHT = 68;
const HUB_WIDTH = 198;
const HUB_HEIGHT = 90;
const MEMBER_SIZE = 26;
const COLUMNS = 6;

interface Point {
  x: number;
  y: number;
}

function branchHeight(members: MuhoNode[]) {
  return members.length
    ? CARD_HEIGHT + 10 + Math.ceil(members.length / COLUMNS) * MEMBER_SIZE
    : CARD_HEIGHT;
}

function narrowPosition(index: number, count: number, height: number) {
  const pairs = Math.floor(count / 2);
  const above = Math.floor(pairs / 2);
  const step = height + 22;
  const first = (HUB_HEIGHT + height) / 2 + 34;
  if (count < 3) return { x: 0, y: index ? first : -first };
  if (count % 2 && !index) return { x: 0, y: -first - above * step };
  const offset = index - (count % 2);
  const right = offset < pairs;
  const row = right ? offset : pairs * 2 - offset - 1;
  const y = row < above ? -first - (above - row - 1) * step : first + (row - above) * step;
  return { x: (right ? 1 : -1) * (CARD_WIDTH / 2 + 22), y };
}

function placeBranches(nodes: MuhoNode[], narrow: boolean) {
  const { center, branches } = groupBranches(nodes);
  const count = branches.length;
  const top = count <= 2 || count === 4 ? 0 : Math.max(1, Math.floor(count / 5));
  const bottom = count === 1 ? 1 : top - (count % 2);
  const side = (count - top - bottom) / 2;
  const height = Math.max(CARD_HEIGHT, ...branches.map((branch) => branchHeight(branch.members)));
  const step = Math.max(height + 24, side > 2 ? 116 : 164);
  const radiusY = Math.max(172, ((side - 1) * step) / 2 + height + 30);
  const radiusX = Math.max(242, ((Math.max(top, bottom) + 1) * (CARD_WIDTH + 24)) / 2);
  const positions = new Map<string, Point>();
  if (center) positions.set(center.id, { x: 0, y: 0 });

  const placed = branches.map(({ lead, members }, index) => {
    const horizontal = (index >= top && index < top + side) || index >= top + side + bottom;
    let x: number;
    let y: number;
    if (narrow) {
      ({ x, y } = narrowPosition(index, count, height));
    } else if (horizontal) {
      const right = index < top + side;
      const row = right ? index - top : count - index - 1;
      y = (row - (side - 1) / 2) * step;
      x = (right ? 1 : -1) * (radiusX + 32 * (1 - (y / radiusY) ** 2));
    } else {
      const above = index < top;
      const column = above ? index : index - top - side;
      x = (column - ((above ? top : bottom) - 1) / 2) * (CARD_WIDTH + 24) * (above ? 1 : -1);
      y = above ? -radiusY : radiusY;
    }
    const cardHeight = branchHeight(members);
    const left = x - CARD_WIDTH / 2;
    const upper = y - cardHeight / 2;
    positions.set(lead.id, { x, y: upper + CARD_HEIGHT / 2 });
    members.forEach((member, offset) =>
      positions.set(member.id, {
        x: left + 14 + ((offset % COLUMNS) + 0.5) * MEMBER_SIZE,
        y: upper + CARD_HEIGHT + (Math.floor(offset / COLUMNS) + 0.5) * MEMBER_SIZE,
      }),
    );
    const sidePort = narrow ? x !== 0 : horizontal;
    const endX = sidePort ? x - (Math.sign(x) * CARD_WIDTH) / 2 : x;
    const endY = sidePort ? y : y - (Math.sign(y) * cardHeight) / 2;
    const startX = !narrow && horizontal ? (Math.sign(x) * HUB_WIDTH) / 2 : 0;
    const startY = !narrow && horizontal ? 0 : (Math.sign(y) * HUB_HEIGHT) / 2;
    const midX = (startX + endX) / 2;
    const midY = (startY + endY) / 2;
    let control = sidePort
      ? `${midX} ${startY} ${midX} ${endY}`
      : `${startX} ${midY} ${endX} ${midY}`;
    if (narrow && sidePort) control = `0 ${endY} 0 ${endY}`;
    return {
      lead,
      members,
      left,
      upper,
      endX,
      endY,
      path: `M ${startX} ${startY} C ${control} ${endX} ${endY}`,
    };
  });
  const width = Math.max(
    HUB_WIDTH,
    ...placed.map((item) => Math.abs(item.left + CARD_WIDTH / 2) * 2 + CARD_WIDTH),
  );
  const minY = Math.min(-HUB_HEIGHT / 2, ...placed.map((item) => item.upper));
  const maxY = Math.max(
    HUB_HEIGHT / 2,
    ...placed.map((item) => item.upper + branchHeight(item.members)),
  );
  return { center, placed, positions, width, height: maxY - minY, centerY: (maxY + minY) / 2 };
}

export function ConstellationView({
  mission,
  selectedNodeId,
  onOpenNodeTab,
  onOpenSpawnModal,
  onChangeView,
  onOverview,
}: TopologyViewProps) {
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Point | null>(null);
  const [viewport, setViewport] = useState({ x: 0, y: 0, zoom: 1 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hovered = mission.nodes.find((node) => node.id === hoveredId);
  const [focusAlerts, setFocusAlerts] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [stageHeight, setStageHeight] = useState(0);
  const layout = useMemo(() => placeBranches(mission.nodes, narrow), [mission.nodes, narrow]);
  const { center, width, height, centerY } = layout;
  const done = mission.nodes.filter((node) => node.status === 'done').length;
  const alerts = mission.nodes.filter(needsAttention).length;
  const focused = focusAlerts && alerts > 0;
  const total = mission.nodes.length;
  const percent = total ? Math.round((done / total) * 100) : 0;

  const fit = useCallback(() => {
    const element = stage.current;
    if (!element?.clientWidth || !element.clientHeight) return;
    setStageHeight(element.clientHeight);
    setNarrow(element.clientWidth < 620 && element.clientHeight > element.clientWidth * 0.9);
    const zoom = Math.max(
      0.05,
      Math.min(1.12, (element.clientWidth - 44) / width, (element.clientHeight - 48) / height),
    );
    setViewport({ x: element.clientWidth / 2, y: element.clientHeight / 2 - centerY * zoom, zoom });
  }, [width, height, centerY]);

  useEffect(() => {
    fit();
    if (!stage.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [fit, mission.id, total]);

  function zoomAt(
    factor: number,
    x = (stage.current?.clientWidth ?? 0) / 2,
    y = (stage.current?.clientHeight ?? 0) / 2,
  ) {
    setViewport((previous) => {
      const zoom = Math.max(0.05, Math.min(2.5, previous.zoom * factor));
      const ratio = zoom / previous.zoom;
      return { x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio, zoom };
    });
  }

  const links = useMemo(() => {
    const connections = new Map<string, { from: Point; to: Point; active: boolean }>();
    const nodes = new Map(mission.nodes.map((node) => [node.id, node]));
    for (const event of mission.auditEvents) {
      const { from, to } = event;
      if (from === to || nodes.get(from)?.parent === to || nodes.get(to)?.parent === from) continue;
      const source = layout.positions.get(from);
      const target = layout.positions.get(to);
      if (!source || !target) continue;
      const key = [from, to].sort().join('→');
      connections.set(key, {
        from: source,
        to: target,
        active: from === hovered?.id || to === hovered?.id,
      });
      if (connections.size >= 24) break;
    }
    return connections;
  }, [mission.auditEvents, mission.nodes, layout.positions, hovered?.id]);

  function nodeProps(node: MuhoNode) {
    return {
      type: 'button' as const,
      'aria-label': nodeTitle(node),
      'aria-current': node.id === selectedNodeId,
      onClick: () => onOpenNodeTab(node.id),
      onMouseEnter: () => setHoveredId(node.id),
      onMouseLeave: () => setHoveredId(null),
      onFocus: () => setHoveredId(node.id),
      onBlur: () => setHoveredId(null),
    };
  }

  const summary = (
    <>
      <span className="flex w-full items-center gap-2.5">
        {center ? (
          <NodeIcon node={center} />
        ) : (
          <span className="flex size-[32px] shrink-0 items-center justify-center rounded-lg bg-white/15 dark:bg-black/10">
            <Boxes size={18} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">
            {center ? nodeDisplayName(center) : mission.name || mission.id}
          </span>
          <span className="flex items-center gap-2 text-[12px] opacity-80">
            {center && <NodeState status={getNodeDisplayStatus(center)} />}
            {total} {tr('个节点')}
          </span>
        </span>
      </span>
      <span className="flex w-full items-center gap-2 text-[11px] tabular-nums">
        <span
          className={`h-1 flex-1 overflow-hidden rounded-full ${center ? 'bg-subtle' : 'bg-white/20 dark:bg-black/20'}`}
        >
          <span className="block h-full bg-emerald-500" style={{ width: `${percent}%` }} />
        </span>
        {tr('已完成')} {percent}%
      </span>
    </>
  );
  const hubClass = `absolute flex flex-col justify-between rounded-xl border px-[14px] py-[12px] text-left shadow-sm ${center ? 'bg-surface' : 'bg-accent'} ${
    center && center.id === selectedNodeId
      ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
      : 'border-strong'
  }`;
  const hubStyle = {
    left: -HUB_WIDTH / 2,
    top: -HUB_HEIGHT / 2,
    width: HUB_WIDTH,
    height: HUB_HEIGHT,
  };
  const hoverPoint = hovered && layout.positions.get(hovered.id);
  const hoverY = viewport.y + (hoverPoint?.y ?? 0) * viewport.zoom;
  const tooltipOffset = 48 * viewport.zoom;
  const showAbove = hoverY + tooltipOffset + 108 > stageHeight;

  return (
    <>
      <TopologyToolbar
        onOverview={onOverview}
        view="constellation"
        onChangeView={onChangeView}
        onOpenSpawnModal={onOpenSpawnModal}
      >
        {alerts > 0 && (
          <ToolButton
            icon={Crosshair}
            label={tr('异常聚焦')}
            active={focused}
            onClick={() => setFocusAlerts(!focused)}
          >
            <span className="hidden @[540px]:inline">{tr('异常聚焦')}</span>
            {alerts}
          </ToolButton>
        )}
      </TopologyToolbar>
      <div
        ref={stage}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-rail/60 select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as Element).closest('button')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX - viewport.x, y: event.clientY - viewport.y };
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          setViewport({
            x: event.clientX - drag.current.x,
            y: event.clientY - drag.current.y,
            zoom: viewport.zoom,
          });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onWheel={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          zoomAt(
            Math.exp(-event.deltaY * 0.002),
            event.clientX - rect.left,
            event.clientY - rect.top,
          );
        }}
      >
        <div
          className="absolute origin-top-left"
          style={{
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
          }}
        >
          <svg
            aria-hidden="true"
            width="1"
            height="1"
            className="pointer-events-none absolute overflow-visible"
            fill="none"
          >
            {Array.from(links, ([key, { from, to, active }]) => (
              <path
                key={key}
                d={`M ${from.x} ${from.y} Q 0 0 ${to.x} ${to.y}`}
                stroke="var(--edge-lateral)"
                opacity={active ? 0.75 : 0.18}
                strokeDasharray="4 5"
              />
            ))}
            {layout.placed.map(({ lead, members, path, endX, endY }) => {
              const highlighted =
                hovered?.id === lead.id || members.some((node) => node.id === hovered?.id);
              const color = highlighted ? 'var(--accent)' : 'var(--edge-default)';
              return (
                <g key={lead.id} stroke={color} strokeWidth={1.5}>
                  <path d={path} />
                  <circle cx={endX} cy={endY} r={3} fill="var(--bg-surface)" />
                </g>
              );
            })}
          </svg>
          {center ? (
            <button
              {...nodeProps(center)}
              style={hubStyle}
              className={`${hubClass} cursor-pointer hover:border-[var(--text-muted)]`}
            >
              {summary}
            </button>
          ) : (
            <div style={hubStyle} className={hubClass}>
              {summary}
            </div>
          )}
          {layout.placed.map(({ lead, members, left, upper }) => {
            const dim = focused && !needsAttention(lead) && !members.some(needsAttention);
            return (
              <div
                key={lead.id}
                style={{ left, top: upper, width: CARD_WIDTH }}
                className={`absolute rounded-xl bg-surface shadow-xs transition-opacity ${dim ? 'opacity-35' : ''}`}
              >
                <button
                  {...nodeProps(lead)}
                  style={{ height: CARD_HEIGHT }}
                  className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 text-left hover:bg-elevated/50 ${
                    lead.id === selectedNodeId ? 'ring-2 ring-[var(--accent)]' : ''
                  }`}
                >
                  <NodeIcon node={lead} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold text-primary">
                      {nodeDisplayName(lead)}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <NodeState status={getNodeDisplayStatus(lead)} />
                      <span className="truncate text-xs text-muted">
                        {lead.agent?.client ?? tr('终端')}
                      </span>
                    </span>
                  </span>
                </button>
                {members.length > 0 && (
                  <div className="grid grid-cols-6 px-[14px] pb-[10px]">
                    {members.map((member) => (
                      <button
                        key={member.id}
                        {...nodeProps(member)}
                        style={{ height: MEMBER_SIZE }}
                        className={`flex cursor-pointer items-center justify-center rounded-md hover:bg-elevated ${
                          member.id === selectedNodeId ? 'ring-1 ring-[var(--accent)]' : ''
                        } ${focused && !needsAttention(member) ? 'opacity-35' : ''}`}
                      >
                        <span className="relative flex size-[22px] items-center justify-center rounded-md border border-hairline bg-rail">
                          <NodeAppIcon node={member} className="size-3.5" />
                          <span className="absolute -right-0.5 -bottom-0.5 flex rounded-full bg-surface ring-1 ring-[var(--bg-surface)]">
                            <StatusDot status={getNodeDisplayStatus(member)} size="sm" />
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="pointer-events-none absolute inset-0 rounded-xl border border-strong" />
              </div>
            );
          })}
        </div>
        {hovered && hoverPoint && (
          <div
            className="pointer-events-none absolute z-10 max-w-full w-56 rounded-lg border border-strong bg-surface p-3 text-xs text-secondary shadow-md"
            style={{
              left: `clamp(4px, ${viewport.x + hoverPoint.x * viewport.zoom - 112}px, 100% - 228px)`,
              top: showAbove ? hoverY - tooltipOffset : hoverY + tooltipOffset,
              transform: showAbove ? 'translateY(-100%)' : undefined,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <strong className="truncate text-primary">{nodeDisplayName(hovered)}</strong>
              <NodeState status={getNodeDisplayStatus(hovered)} />
            </div>
            <div className="mt-1 truncate">
              {shortHost(hovered.hc.machine)} · {hovered.agent?.client ?? tr('终端')}
            </div>
            <div className="mt-1 line-clamp-2">
              {hovered.statusReason || hovered.agent?.role || hovered.description}
            </div>
          </div>
        )}
      </div>
      <TopologyFooter nodes={mission.nodes}>
        <ZoomControls
          zoom={viewport.zoom}
          onZoomOut={() => zoomAt(1 / 1.2)}
          onZoomIn={() => zoomAt(1.2)}
          onFit={fit}
        />
      </TopologyFooter>
    </>
  );
}
