import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Maximize2, Minus, Plus } from 'lucide-react';
import { Mission, MuhoNode, nodeDisplayName } from '../../types/muho';
import { shortHost } from '../StatusBadge';

export interface ConstellationViewProps {
  mission: Mission;
  selectedNodeId: string;
  onOpenNodeTab: (nodeId: string) => void;
  onOpenSpawnModal: (parentId: string | null) => void;
}

const STATUS_COLOR: Record<string, string> = {
  working: '#eab308',
  done: '#10b981',
  blocked: '#f97316',
  need_human: '#0ea5e9',
  disconnected: '#f43f5e',
  idle: '#71717a',
  pty: '#8b5cf6',
};

const SQUAD_COLORS = ['#38bdf8', '#eab308', '#34d399', '#f472b6', '#a78bfa', '#fb923c'];

const HARNESS_CODE: Record<string, string> = {
  codex: 'CX',
  claude: 'CL',
  agy: 'AG',
  kimi: 'KM',
  pi: 'PI',
  opencode: 'OC',
};

interface StatusCounts {
  done: number;
  working: number;
  blocked: number;
  need_human: number;
  disconnected: number;
  idle: number;
  total: number;
}

function countStatuses(list: MuhoNode[]): StatusCounts {
  const c: StatusCounts = {
    done: 0,
    working: 0,
    blocked: 0,
    need_human: 0,
    disconnected: 0,
    idle: 0,
    total: list.length,
  };
  for (const n of list) {
    if (n.status === 'done') c.done += 1;
    else if (n.status === 'working') c.working += 1;
    else if (n.status === 'blocked') c.blocked += 1;
    else if (n.status === 'need_human') c.need_human += 1;
    else if (n.status === 'disconnected') c.disconnected += 1;
    else c.idle += 1;
  }
  return c;
}

function colorForNode(node: MuhoNode): string {
  if (
    node.agent === null &&
    node.status !== 'blocked' &&
    node.status !== 'need_human' &&
    node.status !== 'disconnected'
  ) {
    return STATUS_COLOR.pty ?? '#8b5cf6';
  }
  return STATUS_COLOR[node.status] ?? '#71717a';
}

function nodeCode(node: MuhoNode): string {
  if (node.agent === null) return 'SH';
  return HARNESS_CODE[node.agent.client] ?? 'AG';
}

function statusLabel(status: string): string {
  if (status === 'working') return '运行中';
  if (status === 'done') return '已完成';
  if (status === 'blocked') return '受阻';
  if (status === 'need_human') return '待人工';
  if (status === 'disconnected') return '离线';
  return '空闲';
}

function RingSvg({
  stats,
  radius,
  strokeW,
}: {
  stats: StatusCounts;
  radius: number;
  strokeW: number;
}) {
  const size = (radius + strokeW + 2) * 2;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * radius;
  const segs: Array<[number, string]> = [
    [stats.done, STATUS_COLOR.done ?? '#10b981'],
    [stats.working, STATUS_COLOR.working ?? '#eab308'],
    [stats.need_human, STATUS_COLOR.need_human ?? '#0ea5e9'],
    [stats.blocked, STATUS_COLOR.blocked ?? '#f97316'],
    [stats.disconnected, STATUS_COLOR.disconnected ?? '#f43f5e'],
  ];
  let offset = 0;

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      style={{
        position: 'absolute',
        inset: -(strokeW + 2),
        width: size,
        height: size,
        transform: 'rotate(-90deg)',
        pointerEvents: 'none',
      }}
    >
      <circle
        cx={cx}
        cy={cy}
        r={radius}
        fill="none"
        stroke="var(--border-hairline)"
        strokeWidth={strokeW}
      />
      {stats.total > 0 &&
        segs.map(([val, col], idx) => {
          if (val <= 0) return null;
          const segArc = (val / stats.total) * circ;
          const len = Math.max(0, segArc - 1.5);
          const dashOffset = -offset;
          offset += segArc;
          return (
            <circle
              key={idx}
              cx={cx}
              cy={cy}
              r={radius}
              fill="none"
              stroke={col}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeDasharray={`${len} ${circ}`}
              strokeDashoffset={dashOffset}
            />
          );
        })}
    </svg>
  );
}

interface PlacedSector {
  key: string;
  label: string;
  color: string;
  startA: number;
  endA: number;
  midA: number;
  leadNode: MuhoNode | null;
  descendants: MuhoNode[];
}

export const ConstellationView: React.FC<ConstellationViewProps> = ({
  mission,
  selectedNodeId,
  onOpenNodeTab,
  onOpenSpawnModal,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [focusAlertsOnly, setFocusAlertsOnly] = useState(false);
  const draggingRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);

  const layout = useMemo(() => {
    const nodes = mission.nodes;
    const idSet = new Set(nodes.map((n) => n.id));
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const childrenMap = new Map<string | null, MuhoNode[]>();
    for (const n of nodes) {
      const p = n.parent && n.parent !== n.id && idSet.has(n.parent) ? n.parent : null;
      const arr = childrenMap.get(p) ?? [];
      arr.push(n);
      childrenMap.set(p, arr);
    }

    const roots = childrenMap.get(null) ?? [];
    const singleRoot = roots.length === 1 ? roots[0] ?? null : null;
    const coreNode = singleRoot;

    // Collect top-level sectors (either children of single root, or roots themselves in a forest)
    const sectorSeeds = singleRoot ? (childrenMap.get(singleRoot.id) ?? []) : roots;
    const CX = 540;
    const CY = 430;
    const rLead = sectorSeeds.length <= 2 ? 158 : 178;
    const rInner = rLead + 112;
    const rOuter = rLead + 186;

    const visitedGlobal = new Set<string>();
    if (coreNode) visitedGlobal.add(coreNode.id);

    const gatherSubtree = (rootId: string): MuhoNode[] => {
      const out: MuhoNode[] = [];
      const stack = [...(childrenMap.get(rootId) ?? [])];
      while (stack.length > 0) {
        const cur = stack.shift();
        if (!cur || visitedGlobal.has(cur.id)) continue;
        visitedGlobal.add(cur.id);
        out.push(cur);
        for (const k of childrenMap.get(cur.id) ?? []) {
          if (!visitedGlobal.has(k.id)) stack.push(k);
        }
      }
      return out;
    };

    const sectors: PlacedSector[] = sectorSeeds.map((seed, idx) => {
      visitedGlobal.add(seed.id);
      const descendants = gatherSubtree(seed.id);
      const span = (Math.PI * 2) / Math.max(1, sectorSeeds.length);
      const startA = -Math.PI / 2 - span / 2 + idx * span;
      return {
        key: seed.id,
        label: nodeDisplayName(seed),
        color: SQUAD_COLORS[idx % SQUAD_COLORS.length] ?? '#38bdf8',
        startA,
        endA: startA + span,
        midA: startA + span / 2,
        leadNode: seed,
        descendants,
      };
    });

    // Any disconnected cycle members fall into an extra orbit sector cleanly
    const orphans = nodes.filter((n) => !visitedGlobal.has(n.id));
    if (orphans.length > 0) {
      const idx = sectors.length;
      const total = idx + 1;
      const span = (Math.PI * 2) / total;
      sectors.forEach((sec, i) => {
        sec.startA = -Math.PI / 2 - span / 2 + i * span;
        sec.endA = sec.startA + span;
        sec.midA = sec.startA + span / 2;
      });
      const first = orphans[0];
      if (first) {
        sectors.push({
          key: '__cycles__',
          label: 'OTHER',
          color: '#94a3b8',
          startA: -Math.PI / 2 - span / 2 + idx * span,
          endA: -Math.PI / 2 - span / 2 + (idx + 1) * span,
          midA: -Math.PI / 2 - span / 2 + (idx + 0.5) * span,
          leadNode: first,
          descendants: orphans.slice(1),
        });
      }
    }

    const pos = new Map<string, { x: number; y: number }>();
    if (coreNode) pos.set(coreNode.id, { x: CX, y: CY });

    let hasOuterRing = false;
    for (const sec of sectors) {
      const span = sec.endA - sec.startA;
      if (sec.leadNode) {
        pos.set(sec.leadNode.id, {
          x: CX + Math.cos(sec.midA) * rLead,
          y: CY + Math.sin(sec.midA) * rLead,
        });
      }
      const kids = sec.descendants;
      const innerCap = Math.min(kids.length, 13);
      if (kids.length > 13) hasOuterRing = true;
      kids.forEach((k, ki) => {
        const onOuter = ki >= 13;
        const ringR = onOuter ? rOuter : rInner;
        const localTotal = onOuter ? kids.length - 13 : innerCap;
        const localIdx = onOuter ? ki - 13 : ki;
        const pad = Math.min(0.28, span * 0.16);
        const usable = Math.max(0.18, span - pad * 2);
        const ka =
          localTotal === 1
            ? sec.midA
            : sec.midA - usable / 2 + (localIdx / (localTotal - 1)) * usable;
        pos.set(k.id, {
          x: CX + Math.cos(ka) * ringR,
          y: CY + Math.sin(ka) * ringR,
        });
      });
    }

    const rLabel = hasOuterRing ? rOuter + 54 : rInner + 52;
    const maxR = sectors.length === 0 ? 180 : rLabel + 42;

    // Build lateral edges from audit events (deduped)
    const lateralPairs: Array<{ from: string; to: string }> = [];
    const seenPairs = new Set<string>();
    for (const ev of mission.auditEvents) {
      if (!pos.has(ev.from) || !pos.has(ev.to) || ev.from === ev.to) continue;
      const fn = nodeById.get(ev.from);
      const tn = nodeById.get(ev.to);
      if (!fn || !tn || fn.parent === tn.id || tn.parent === fn.id) continue;
      const key = `${ev.from}->${ev.to}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      lateralPairs.push({ from: ev.from, to: ev.to });
      if (lateralPairs.length >= 24) break;
    }

    // Squad membership map for Focus + Context hover
    const squadByNodeId = new Map<string, string>();
    for (const sec of sectors) {
      if (sec.leadNode) squadByNodeId.set(sec.leadNode.id, sec.key);
      for (const d of sec.descendants) squadByNodeId.set(d.id, sec.key);
    }

    return {
      CX,
      CY,
      rLead,
      rInner,
      rOuter,
      rLabel,
      hasOuterRing,
      maxR,
      coreNode,
      sectors,
      pos,
      lateralPairs,
      squadByNodeId,
      nodeById,
      allStats: countStatuses(nodes),
    };
  }, [mission.nodes, mission.auditEvents]);

  const fitView = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const sw = el.clientWidth;
    const sh = el.clientHeight;
    if (sw <= 0 || sh <= 0) return;
    const diam = layout.maxR * 2;
    const z = Math.min(1.08, Math.max(0.18, Math.min((sw - 64) / diam, (sh - 96) / diam)));
    setZoom(z);
    setPan({
      x: sw / 2 - layout.CX * z,
      y: sh / 2 - layout.CY * z + 10,
    });
  }, [layout.CX, layout.CY, layout.maxR]);

  useEffect(() => {
    fitView();
  }, [mission.id, mission.nodes.length, fitView]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fitView());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitView]);

  const activeId = hoveredId ?? null;
  const relatedIds = useMemo(() => {
    if (!activeId) return null;
    const set = new Set<string>([activeId]);
    const activeNode = layout.nodeById.get(activeId);
    if (activeNode?.parent) set.add(activeNode.parent);
    const activeSquad = layout.squadByNodeId.get(activeId);
    if (activeSquad) {
      const sec = layout.sectors.find((s) => s.key === activeSquad);
      if (sec?.leadNode?.id === activeId) {
        for (const d of sec.descendants) set.add(d.id);
      } else if (sec?.leadNode) {
        set.add(sec.leadNode.id);
      }
    }
    for (const lp of layout.lateralPairs) {
      if (lp.from === activeId) set.add(lp.to);
      if (lp.to === activeId) set.add(lp.from);
    }
    return set;
  }, [activeId, layout]);

  const alertCount = layout.allStats.blocked + layout.allStats.need_human + layout.allStats.disconnected;
  const donePct =
    layout.allStats.total > 0
      ? Math.round((layout.allStats.done / layout.allStats.total) * 100)
      : 0;

  const isDimNode = (n: MuhoNode, isLead = false) => {
    if (focusAlertsOnly) {
      const urgent =
        n.status === 'blocked' || n.status === 'need_human' || n.status === 'disconnected';
      return !urgent && !isLead && n.id !== layout.coreNode?.id;
    }
    if (relatedIds) return !relatedIds.has(n.id);
    return false;
  };

  const hoveredNode = hoveredId ? layout.nodeById.get(hoveredId) ?? null : null;

  return (
    <div
      ref={stageRef}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.bg) return;
        draggingRef.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y };
      }}
      onMouseMove={(e) => {
        const d = draggingRef.current;
        if (d) {
          setPan({ x: d.px + (e.clientX - d.sx), y: d.py + (e.clientY - d.sy) });
        }
        if (hoveredId) {
          setHoverPos({ x: e.clientX, y: e.clientY });
        }
      }}
      onMouseUp={() => {
        draggingRef.current = null;
      }}
      onMouseLeave={() => {
        draggingRef.current = null;
        setHoveredId(null);
      }}
      onWheel={(e) => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return;
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const nextZ = Math.min(2.2, Math.max(0.18, zoom * (e.deltaY < 0 ? 1.1 : 0.91)));
        setPan({
          x: mx - (mx - pan.x) * (nextZ / zoom),
          y: my - (my - pan.y) * (nextZ / zoom),
        });
        setZoom(nextZ);
      }}
      style={{
        backgroundImage:
          'radial-gradient(circle at 50% 50%, color-mix(in oklab, #0ea5e9 11%, transparent) 0%, transparent 42%), radial-gradient(var(--flow-dot) 1px, transparent 1px)',
        backgroundSize: '100% 100%, 24px 24px',
      }}
      className="relative flex-1 min-h-0 min-w-0 overflow-hidden bg-canvas cursor-grab active:cursor-grabbing select-none"
    >
      {/* Top-right compact controls */}
      <div className="pointer-events-auto absolute right-3 top-3 z-20 flex items-center gap-1.5">
        {alertCount > 0 && (
          <button
            type="button"
            onClick={() => setFocusAlertsOnly((v) => !v)}
            className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium backdrop-blur-md transition-colors cursor-pointer ${
              focusAlertsOnly
                ? 'border-orange-500/50 bg-orange-500/15 text-orange-700 dark:text-orange-300'
                : 'border-hairline bg-surface/90 text-secondary hover:text-primary'
            }`}
          >
            <Crosshair className="h-3 w-3" />
            <span>{focusAlertsOnly ? '显示全部星群' : `异常聚焦 (${alertCount})`}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => onOpenSpawnModal(null)}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-strong bg-surface/95 px-2.5 text-[11.5px] font-medium text-primary backdrop-blur-md hover:bg-elevated transition-colors cursor-pointer"
        >
          <Plus className="h-3 w-3" />
          <span>添加节点</span>
        </button>
      </div>

      {/* Pan/Zoom Viewport */}
      <div
        data-bg="1"
        style={{
          position: 'absolute',
          inset: 0,
          transformOrigin: '0 0',
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
        }}
      >
        <svg
          data-bg="1"
          style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}
          width={layout.CX * 2}
          height={layout.CY * 2}
        >
          <defs>
            {layout.sectors.map((sec, idx) => {
              const arcPad = Math.min(0.11, (sec.endA - sec.startA) * 0.1);
              const a0 = sec.startA + arcPad;
              const a1 = sec.endA - arcPad;
              if (a1 <= a0) return null;
              const rTxt = layout.rLabel + (sec.midA > 0 && sec.midA < Math.PI ? 18 : 14);
              const large = a1 - a0 > Math.PI ? 1 : 0;
              const flip = sec.midA > 0 && sec.midA < Math.PI;
              const d = flip
                ? `M${layout.CX + Math.cos(a1) * rTxt},${layout.CY + Math.sin(a1) * rTxt} A${rTxt},${rTxt} 0 ${large},0 ${layout.CX + Math.cos(a0) * rTxt},${layout.CY + Math.sin(a0) * rTxt}`
                : `M${layout.CX + Math.cos(a0) * rTxt},${layout.CY + Math.sin(a0) * rTxt} A${rTxt},${rTxt} 0 ${large},1 ${layout.CX + Math.cos(a1) * rTxt},${layout.CY + Math.sin(a1) * rTxt}`;
              return <path key={`lblp-${idx}`} id={`muho-sec-arc-${mission.id}-${idx}`} d={d} />;
            })}
          </defs>

          {/* Engraved concentric rings */}
          <circle
            cx={layout.CX}
            cy={layout.CY}
            r={layout.rLead}
            fill="none"
            stroke="var(--border-hairline)"
            strokeWidth={1}
          />
          {layout.sectors.some((s) => s.descendants.length > 0) && (
            <circle
              cx={layout.CX}
              cy={layout.CY}
              r={layout.rInner}
              fill="none"
              stroke="var(--border-hairline)"
              strokeDasharray="2 7"
            />
          )}
          {layout.hasOuterRing && (
            <circle
              cx={layout.CX}
              cy={layout.CY}
              r={layout.rOuter}
              fill="none"
              stroke="var(--border-hairline)"
              strokeDasharray="2 7"
            />
          )}

          {/* Subtle cardinal ticks */}
          {Array.from({ length: 24 }, (_, i) => {
            const deg = i * 15;
            const a = (deg * Math.PI) / 180;
            const major = deg % 90 === 0;
            const r0 = layout.rLabel - 15;
            const r1 = major ? layout.rLabel - 4 : layout.rLabel - 10;
            return (
              <line
                key={deg}
                x1={layout.CX + Math.cos(a) * r0}
                y1={layout.CY + Math.sin(a) * r0}
                x2={layout.CX + Math.cos(a) * r1}
                y2={layout.CY + Math.sin(a) * r1}
                stroke="var(--border-hairline)"
                strokeWidth={major ? 1.5 : 1}
              />
            );
          })}

          {/* Curved outer sector arcs + labels */}
          {layout.sectors.map((sec, idx) => {
            const arcPad = Math.min(0.11, (sec.endA - sec.startA) * 0.1);
            const a0 = sec.startA + arcPad;
            const a1 = sec.endA - arcPad;
            if (a1 <= a0) return null;
            const large = a1 - a0 > Math.PI ? 1 : 0;
            const d = `M${layout.CX + Math.cos(a0) * layout.rLabel},${layout.CY + Math.sin(a0) * layout.rLabel} A${layout.rLabel},${layout.rLabel} 0 ${large},1 ${layout.CX + Math.cos(a1) * layout.rLabel},${layout.CY + Math.sin(a1) * layout.rLabel}`;
            const count = (sec.leadNode ? 1 : 0) + sec.descendants.length;
            return (
              <g key={`sec-${sec.key}`}>
                <path
                  d={d}
                  fill="none"
                  stroke={sec.color}
                  strokeWidth={2.5}
                  strokeOpacity={0.35}
                  strokeLinecap="round"
                />
                <text
                  fill="var(--text-secondary)"
                  fontSize={10.5}
                  fontWeight={600}
                  letterSpacing="0.1em"
                  opacity={0.8}
                >
                  <textPath
                    href={`#muho-sec-arc-${mission.id}-${idx}`}
                    startOffset="50%"
                    textAnchor="middle"
                  >
                    {`${sec.label.slice(0, 14).toUpperCase()} · ${count}`}
                  </textPath>
                </text>
              </g>
            );
          })}

          {/* Curved parent->child links */}
          {mission.nodes.map((n) => {
            const pId = n.parent && layout.pos.has(n.parent) ? n.parent : null;
            const a = pId ? layout.pos.get(pId) : undefined;
            const b = layout.pos.get(n.id);
            if (!a || !b) return null;
            const isLeadEdge = pId === layout.coreNode?.id;
            const parentNode = pId ? layout.nodeById.get(pId) : undefined;
            const dim =
              isDimNode(n, isLeadEdge) && (!parentNode || isDimNode(parentNode, true));
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const pull = isLeadEdge ? 0.16 : 0.22;
            const cxp = mx + (layout.CX - mx) * pull;
            const cyp = my + (layout.CY - my) * pull;
            const d = `M${a.x},${a.y} Q${cxp},${cyp} ${b.x},${b.y}`;
            const urgent = n.status === 'blocked' || n.status === 'need_human';
            const stroke =
              n.status === 'blocked'
                ? '#f97316'
                : n.status === 'need_human'
                  ? '#0ea5e9'
                  : isLeadEdge
                    ? 'var(--border-strong)'
                    : 'var(--edge-default)';
            return (
              <g key={`e-${pId}-${n.id}`} style={{ opacity: dim ? 0.08 : 1, transition: 'opacity 0.18s ease' }}>
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isLeadEdge ? 1.5 : urgent ? 1.4 : 0.9}
                  strokeLinecap="round"
                  strokeDasharray={n.agent === null ? '3 4' : undefined}
                />
                {isLeadEdge && n.status === 'working' && !dim && (
                  <circle r={2.8} fill="#eab308">
                    <animateMotion dur="2.5s" repeatCount="indefinite" path={d} />
                  </circle>
                )}
              </g>
            );
          })}

          {/* Lateral edges */}
          {layout.lateralPairs.map(({ from, to }) => {
            const a = layout.pos.get(from);
            const b = layout.pos.get(to);
            if (!a || !b) return null;
            const dim =
              focusAlertsOnly || (activeId !== null && from !== activeId && to !== activeId);
            return (
              <path
                key={`lat-${from}-${to}`}
                d={`M${a.x},${a.y} Q${layout.CX},${layout.CY} ${b.x},${b.y}`}
                fill="none"
                stroke="#0ea5e9"
                strokeWidth={1.2}
                strokeDasharray="3 6"
                opacity={dim ? 0.06 : 0.55}
              />
            );
          })}
        </svg>

        {/* Core breathing halo */}
        <div
          style={{
            position: 'absolute',
            left: layout.CX,
            top: layout.CY,
            width: 156,
            height: 156,
            borderRadius: '999px',
            transform: 'translate(-50%, -50%)',
            background: 'radial-gradient(circle, color-mix(in oklab, #0ea5e9 18%, transparent) 0%, transparent 70%)',
            pointerEvents: 'none',
          }}
          className="muho-orb-breathe"
        />

        {/* Core Commander Hub */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (layout.coreNode) onOpenNodeTab(layout.coreNode.id);
          }}
          onMouseEnter={(e) => {
            if (!layout.coreNode) return;
            setHoveredId(layout.coreNode.id);
            setHoverPos({ x: e.clientX, y: e.clientY });
          }}
          onMouseLeave={() => setHoveredId(null)}
          style={{
            position: 'absolute',
            left: layout.CX,
            top: layout.CY,
            width: 96,
            height: 96,
            transform: 'translate(-50%, -50%)',
          }}
          className={`flex flex-col items-center justify-center rounded-full border bg-surface/90 backdrop-blur-md shadow-xl transition-transform cursor-pointer hover:scale-105 ${
            layout.coreNode?.id === selectedNodeId ? 'border-accent' : 'border-strong'
          }`}
        >
          <RingSvg stats={layout.allStats} radius={52} strokeW={3.2} />
          <span className="font-mono-code text-[20px] font-bold tracking-tight text-primary">
            {donePct}%
          </span>
          <span className="font-mono-code text-[9px] text-muted">
            {layout.allStats.total} NODES
          </span>
        </button>

        {/* Sector Lead Badges */}
        {layout.sectors.map((sec) => {
          const lead = sec.leadNode;
          if (!lead) return null;
          const p = layout.pos.get(lead.id);
          if (!p) return null;
          const st = countStatuses(sec.descendants.length > 0 ? sec.descendants : [lead]);
          const alerts = st.blocked + st.need_human + st.disconnected;
          const dim = isDimNode(lead, true);
          return (
            <button
              key={`lead-${lead.id}`}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenNodeTab(lead.id);
              }}
              onMouseEnter={(e) => {
                setHoveredId(lead.id);
                setHoverPos({ x: e.clientX, y: e.clientY });
              }}
              onMouseLeave={() => setHoveredId(null)}
              style={{
                position: 'absolute',
                left: p.x,
                top: p.y,
                width: 52,
                height: 52,
                transform: 'translate(-50%, -50%)',
                opacity: dim ? 0.18 : 1,
              }}
              className={`flex flex-col items-center justify-center rounded-full border bg-surface/95 backdrop-blur-md shadow-md transition-all cursor-pointer hover:scale-110 ${
                lead.id === selectedNodeId ? 'border-accent' : 'border-strong'
              }`}
            >
              <RingSvg stats={st} radius={28} strokeW={2.8} />
              <span className="font-mono-code text-[11px] font-bold text-primary">
                {nodeCode(lead)}
              </span>
              {sec.descendants.length > 0 && (
                <span className="font-mono-code text-[8.5px] leading-none text-muted">
                  {sec.descendants.length}
                </span>
              )}
              {alerts > 0 && (
                <span
                  style={{
                    background:
                      st.blocked > 0
                        ? '#f97316'
                        : st.disconnected > 0
                          ? '#f43f5e'
                          : '#0ea5e9',
                  }}
                  className="absolute -right-2 -top-1.5 rounded-full px-1.5 py-0.2 font-mono-code text-[9.5px] font-bold text-white shadow"
                >
                  {alerts}
                </span>
              )}
            </button>
          );
        })}

        {/* Descendant Micro-Orbs */}
        {layout.sectors.flatMap((sec) =>
          sec.descendants.map((n) => {
            const p = layout.pos.get(n.id);
            if (!p) return null;
            const urgent =
              n.status === 'blocked' || n.status === 'need_human' || n.status === 'disconnected';
            const dim = isDimNode(n, false);
            const col = colorForNode(n);
            const sz = urgent ? 16 : n.status === 'working' ? 12 : 9;
            return (
              <React.Fragment key={`orb-${n.id}`}>
                {urgent && !dim && (
                  <div
                    style={{
                      position: 'absolute',
                      left: p.x,
                      top: p.y,
                      width: 18,
                      height: 18,
                      borderColor: col,
                      transform: 'translate(-50%, -50%)',
                      pointerEvents: 'none',
                    }}
                    className="rounded-full border-[1.5px] muho-orb-beacon"
                  />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenNodeTab(n.id);
                  }}
                  onMouseEnter={(e) => {
                    setHoveredId(n.id);
                    setHoverPos({ x: e.clientX, y: e.clientY });
                  }}
                  onMouseLeave={() => setHoveredId(null)}
                  style={{
                    position: 'absolute',
                    left: p.x,
                    top: p.y,
                    width: sz,
                    height: sz,
                    background: col,
                    opacity: dim ? 0.12 : 1,
                    transform: 'translate(-50%, -50%)',
                    boxShadow:
                      urgent || n.status === 'working' ? `0 0 10px ${col}` : '0 1px 3px rgba(0,0,0,0.2)',
                  }}
                  className={`cursor-pointer border transition-transform hover:scale-150 ${
                    n.id === selectedNodeId ? 'border-primary ring-2 ring-sky-500/40' : 'border-canvas'
                  } ${n.agent === null ? 'rounded-[3px]' : 'rounded-full'}`}
                />
              </React.Fragment>
            );
          }),
        )}
      </div>

      {/* Floating Glass Hover Tooltip */}
      {hoveredNode && hoverPos && (
        <div
          style={{
            left: Math.min(
              (typeof window !== 'undefined' ? window.innerWidth : 1200) - 230,
              hoverPos.x + 14,
            ),
            top: Math.min(
              (typeof window !== 'undefined' ? window.innerHeight : 800) - 104,
              hoverPos.y + 14,
            ),
          }}
          className="pointer-events-none fixed z-50 min-w-[180px] max-w-[260px] rounded-xl border border-strong bg-surface/95 px-3 py-2 shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-primary">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: colorForNode(hoveredNode) }}
              />
              <span className="truncate">{nodeDisplayName(hoveredNode)}</span>
            </span>
            <span
              className="shrink-0 font-mono-code text-[10px] font-semibold"
              style={{ color: colorForNode(hoveredNode) }}
            >
              {statusLabel(hoveredNode.status)}
            </span>
          </div>
          <div className="mt-1 font-mono-code text-[10px] text-muted">
            {shortHost(hoveredNode.hc.machine)} ·{' '}
            {hoveredNode.agent ? hoveredNode.agent.client : 'pty'}
          </div>
          {hoveredNode.description && (
            <div className="mt-0.5 line-clamp-2 text-[11px] text-secondary">
              {hoveredNode.description}
            </div>
          )}
        </div>
      )}

      {/* Bottom Zoom Controls */}
      <div className="pointer-events-auto absolute bottom-3 right-3 z-20 inline-flex items-center gap-0.5 rounded-full border border-hairline bg-surface/90 p-1 shadow-sm backdrop-blur-md">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.18, z * 0.82))}
          className="flex h-6 w-6 items-center justify-center rounded-full text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          title="缩小"
        >
          <Minus className="h-3 w-3" />
        </button>
        <span className="min-w-[38px] text-center font-mono-code text-[10.5px] text-secondary">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(2.2, z * 1.2))}
          className="flex h-6 w-6 items-center justify-center rounded-full text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          title="放大"
        >
          <Plus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={fitView}
          className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          title="居中适应"
        >
          <Maximize2 className="h-3 w-3" />
          <span>Fit</span>
        </button>
      </div>
    </div>
  );
};
