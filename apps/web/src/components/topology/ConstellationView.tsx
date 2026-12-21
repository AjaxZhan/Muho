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

const SQUAD_COLORS = ['#0ea5e9', '#eab308', '#10b981', '#ec4899', '#8b5cf6', '#f97316'];

const HARNESS_CODE: Record<string, string> = {
  codex: 'CX',
  claude: 'CL',
  agy: 'AG',
  kimi: 'KM',
  pi: 'PI',
  opencode: 'OC',
};

const HUB_DIAM = 96;
const HUB_RING_R = 54;
const HUB_RING_SW = 3.2;
const LEAD_DIAM = 52;
const LEAD_RING_R = 30.5;
const LEAD_RING_SW = 2.6;

interface StatusCounts {
  done: number;
  working: number;
  blocked: number;
  need_human: number;
  disconnected: number;
  pty: number;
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
    pty: 0,
    idle: 0,
    total: list.length,
  };
  for (const n of list) {
    if (n.status === 'done') c.done += 1;
    else if (n.status === 'working') c.working += 1;
    else if (n.status === 'blocked') c.blocked += 1;
    else if (n.status === 'need_human') c.need_human += 1;
    else if (n.status === 'disconnected') c.disconnected += 1;
    else if (n.agent === null) c.pty += 1;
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

function statusLabel(status: string, isPureTerminal = false): string {
  if (status === 'working') return '运行中';
  if (status === 'done') return '已完成';
  if (status === 'blocked') return '受阻';
  if (status === 'need_human') return '待人工';
  if (status === 'disconnected') return '离线';
  if (isPureTerminal) return '终端';
  return '空闲';
}

function sanitizeDomId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function formatSectorTitle(label: string, count: number): string {
  const clean = label.trim() || 'NODE';
  const truncated = clean.length > 16 ? `${clean.slice(0, 15)}…` : clean;
  const display = truncated.toUpperCase();
  return count > 1 ? `${display} · ${count}` : display;
}

function polar(cx: number, cy: number, r: number, a: number): { x: number; y: number } {
  return {
    x: Number((cx + Math.cos(a) * r).toFixed(2)),
    y: Number((cy + Math.sin(a) * r).toFixed(2)),
  };
}

function describeArc(cx: number, cy: number, r: number, a0: number, a1: number, sweep: 0 | 1): string {
  const p0 = polar(cx, cy, r, a0);
  const p1 = polar(cx, cy, r, a1);
  const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  return `M${p0.x},${p0.y} A${r},${r} 0 ${large},${sweep} ${p1.x},${p1.y}`;
}

function describeAnnularWedge(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  a0: number,
  a1: number,
): string {
  const outerStart = polar(cx, cy, rOuter, a0);
  const outerEnd = polar(cx, cy, rOuter, a1);
  const innerEnd = polar(cx, cy, rInner, a1);
  const innerStart = polar(cx, cy, rInner, a0);
  const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  return [
    `M${outerStart.x},${outerStart.y}`,
    `A${rOuter},${rOuter} 0 ${large},1 ${outerEnd.x},${outerEnd.y}`,
    `L${innerEnd.x},${innerEnd.y}`,
    `A${rInner},${rInner} 0 ${large},0 ${innerStart.x},${innerStart.y}`,
    'Z',
  ].join(' ');
}

function RingSvg({
  stats,
  radius,
  strokeW,
  showPty = false,
  dimTrack = false,
}: {
  stats: StatusCounts;
  radius: number;
  strokeW: number;
  showPty?: boolean;
  dimTrack?: boolean;
}) {
  const pad = Math.ceil(strokeW + 4);
  const size = (radius + pad) * 2;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * radius;

  const rawSegs: Array<[number, string]> = [
    [stats.done, STATUS_COLOR.done ?? '#10b981'],
    [stats.working, STATUS_COLOR.working ?? '#eab308'],
    [stats.need_human, STATUS_COLOR.need_human ?? '#0ea5e9'],
    [stats.blocked, STATUS_COLOR.blocked ?? '#f97316'],
    [stats.disconnected, STATUS_COLOR.disconnected ?? '#f43f5e'],
  ];
  if (showPty) {
    rawSegs.push([stats.pty, STATUS_COLOR.pty ?? '#8b5cf6']);
  }

  const activeSegs = rawSegs.filter(([val]) => val > 0);
  const activeTotal = activeSegs.reduce((sum, [val]) => sum + val, 0);
  const hasMultipleOrPartial = activeSegs.length > 1 || (activeSegs.length === 1 && activeTotal < stats.total);
  // With strokeLinecap="round", each end extends strokeW / 2 beyond the dash length.
  // Subtract strokeW + visualGap so rounded caps never collide or kiss.
  const dashGap = hasMultipleOrPartial ? strokeW + 3.2 : 0;

  let offset = 0;

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={size}
      height={size}
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: '50%',
        top: '50%',
        width: size,
        height: size,
        transform: 'translate(-50%, -50%) rotate(-90deg)',
        pointerEvents: 'none',
        overflow: 'visible',
      }}
    >
      <circle
        cx={cx}
        cy={cy}
        r={radius}
        fill="none"
        stroke="var(--border-strong)"
        strokeOpacity={dimTrack ? 0.35 : 0.65}
        strokeWidth={strokeW}
      />
      {stats.total > 0 &&
        activeSegs.map(([val, col], idx) => {
          const segArc = (val / stats.total) * circ;
          if (!hasMultipleOrPartial) {
            return (
              <circle
                key={idx}
                cx={cx}
                cy={cy}
                r={radius}
                fill="none"
                stroke={col}
                strokeWidth={strokeW}
              />
            );
          }
          const len = Math.max(0.1, segArc - dashGap);
          // Shift start forward by half the cap gap so segments stay symmetrically centered in their angular slice
          const dashOffset = -(offset + dashGap / 2);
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
  const [hoveredSectorKey, setHoveredSectorKey] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [focusAlertsOnly, setFocusAlertsOnly] = useState(false);
  const draggingRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);
  const safeMissionId = useMemo(() => sanitizeDomId(mission.id), [mission.id]);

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
    const CY = 440;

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
        color: SQUAD_COLORS[idx % SQUAD_COLORS.length] ?? '#0ea5e9',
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

    const hasDescendants = sectors.some((s) => s.descendants.length > 0);
    const hasOuterRing = sectors.some((s) => s.descendants.length > 13);

    // Compact, optically balanced radii based on actual populated rings
    const rLead =
      sectors.length <= 3
        ? hasDescendants
          ? 148
          : 138
        : hasDescendants
          ? 158
          : 152;
    const rInner = rLead + 96;
    const rOuter = rInner + 70;
    const rCompass =
      sectors.length === 0
        ? 112
        : hasOuterRing
          ? rOuter + 50
          : hasDescendants
            ? rInner + 50
            : rLead + 82;
    const rLabelText = rCompass + 22;
    const maxR = sectors.length === 0 ? 156 : rLabelText + 26;

    const pos = new Map<string, { x: number; y: number }>();
    if (coreNode) pos.set(coreNode.id, { x: CX, y: CY });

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
      kids.forEach((k, ki) => {
        const onOuter = ki >= 13;
        const ringR = onOuter ? rOuter : rInner;
        const localTotal = onOuter ? kids.length - 13 : innerCap;
        const localIdx = onOuter ? ki - 13 : ki;
        const pad = Math.min(0.26, span * 0.16);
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
      rCompass,
      rLabelText,
      hasDescendants,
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
    const usableW = Math.max(120, sw - 56);
    const usableH = Math.max(120, sh - 88);
    const z = Math.min(1.12, Math.max(0.2, Math.min(usableW / diam, usableH / diam)));
    setZoom(z);
    setPan({
      x: sw / 2 - layout.CX * z,
      y: sh / 2 - layout.CY * z + 4,
    });
  }, [layout.CX, layout.CY, layout.maxR]);

  const zoomAtCenter = useCallback((factor: number) => {
    const el = stageRef.current;
    const cx = el ? el.clientWidth / 2 : 0;
    const cy = el ? el.clientHeight / 2 : 0;
    setZoom((prevZ) => {
      const nextZ = Math.min(2.2, Math.max(0.2, prevZ * factor));
      if (el) {
        const ratio = nextZ / prevZ;
        setPan((prevPan) => ({
          x: cx - (cx - prevPan.x) * ratio,
          y: cy - (cy - prevPan.y) * ratio,
        }));
      }
      return nextZ;
    });
  }, []);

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
  const activeSectorKey = hoveredSectorKey ?? (activeId ? layout.squadByNodeId.get(activeId) ?? null : null);

  const relatedIds = useMemo(() => {
    if (hoveredSectorKey && !activeId) {
      const sec = layout.sectors.find((s) => s.key === hoveredSectorKey);
      if (!sec) return null;
      const set = new Set<string>();
      if (layout.coreNode) set.add(layout.coreNode.id);
      if (sec.leadNode) set.add(sec.leadNode.id);
      for (const d of sec.descendants) set.add(d.id);
      return set;
    }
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
  }, [activeId, hoveredSectorKey, layout]);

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

  const legendItems = useMemo(() => {
    const items: Array<{ key: string; label: string; color: string; count: number }> = [
      { key: 'done', label: '已完成', color: STATUS_COLOR.done ?? '#10b981', count: layout.allStats.done },
      { key: 'working', label: '运行中', color: STATUS_COLOR.working ?? '#eab308', count: layout.allStats.working },
      { key: 'need_human', label: '待人工', color: STATUS_COLOR.need_human ?? '#0ea5e9', count: layout.allStats.need_human },
      { key: 'blocked', label: '受阻', color: STATUS_COLOR.blocked ?? '#f97316', count: layout.allStats.blocked },
      { key: 'disconnected', label: '离线', color: STATUS_COLOR.disconnected ?? '#f43f5e', count: layout.allStats.disconnected },
      { key: 'pty', label: '终端', color: STATUS_COLOR.pty ?? '#8b5cf6', count: layout.allStats.pty },
      { key: 'idle', label: '空闲', color: STATUS_COLOR.idle ?? '#71717a', count: layout.allStats.idle },
    ];
    return items.filter((item) => item.count > 0);
  }, [layout.allStats]);

  // Compass geometry: align all ticks strictly to sector boundaries & subdivisions
  const compassTicks = useMemo(() => {
    const ticks: Array<{
      key: string;
      a: number;
      r0: number;
      r1: number;
      w: number;
      opacity: number;
    }> = [];
    if (layout.sectors.length === 0) return ticks;

    const r = layout.rCompass;
    if (layout.sectors.length >= 2) {
      layout.sectors.forEach((sec, idx) => {
        // Sector boundary separator tick sitting right in the gap between arcs
        ticks.push({
          key: `div-${idx}`,
          a: sec.startA,
          r0: r - 7,
          r1: r + 7,
          w: 1.2,
          opacity: 0.65,
        });
        // Subtle inner midpoint pointer tick aligned directly to the lead node axis
        ticks.push({
          key: `mid-${idx}`,
          a: sec.midA,
          r0: r - 11,
          r1: r - 4,
          w: 1.1,
          opacity: 0.45,
        });
        // Evenly spaced minor ticks inside each sector span
        const arcPad = Math.min(0.085, (sec.endA - sec.startA) * 0.08);
        const usableSpan = sec.endA - sec.startA - arcPad * 2;
        const subCount = layout.sectors.length <= 4 ? 6 : 4;
        for (let s = 1; s < subCount; s += 1) {
          if (subCount % 2 === 0 && s === subCount / 2) continue;
          const a = sec.startA + arcPad + (usableSpan * s) / subCount;
          ticks.push({
            key: `sub-${idx}-${s}`,
            a,
            r0: r - 7,
            r1: r - 4,
            w: 0.9,
            opacity: 0.3,
          });
        }
      });
    } else {
      for (let i = 0; i < 12; i += 1) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / 12;
        const major = i % 3 === 0;
        ticks.push({
          key: `solo-${i}`,
          a,
          r0: major ? r - 9 : r - 6,
          r1: r - 3,
          w: major ? 1.2 : 0.9,
          opacity: major ? 0.5 : 0.25,
        });
      }
    }
    return ticks;
  }, [layout.sectors, layout.rCompass]);

  const hubSpokeStartR = HUB_RING_R + HUB_RING_SW / 2 + 4;
  const leadSpokeEndInset = LEAD_RING_R + LEAD_RING_SW / 2 + 4;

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
        setHoveredSectorKey(null);
      }}
      onWheel={(e) => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return;
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const nextZ = Math.min(2.2, Math.max(0.2, zoom * (e.deltaY < 0 ? 1.1 : 0.91)));
        setPan({
          x: mx - (mx - pan.x) * (nextZ / zoom),
          y: my - (my - pan.y) * (nextZ / zoom),
        });
        setZoom(nextZ);
      }}
      style={{
        backgroundImage: 'radial-gradient(var(--flow-dot) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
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
        {/* World-anchored ambient glow so it moves cleanly with pan/zoom */}
        <div
          data-bg="1"
          style={{
            position: 'absolute',
            left: layout.CX,
            top: layout.CY,
            width: layout.rCompass * 2.15,
            height: layout.rCompass * 2.15,
            borderRadius: '999px',
            transform: 'translate(-50%, -50%)',
            background:
              'radial-gradient(circle, color-mix(in oklab, #0ea5e9 8.5%, transparent) 0%, color-mix(in oklab, #0ea5e9 3%, transparent) 38%, transparent 70%)',
            pointerEvents: 'none',
          }}
        />

        <svg
          data-bg="1"
          style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}
          width={layout.CX * 2}
          height={layout.CY * 2}
        >
          <defs>
            {layout.sectors.map((sec, idx) => {
              const span = sec.endA - sec.startA;
              const isSolo = layout.sectors.length === 1;
              const arcPad = isSolo ? 0 : Math.min(0.085, span * 0.08);
              const a0 = isSolo ? -Math.PI / 2 - Math.PI * 0.38 : sec.startA + arcPad;
              const a1 = isSolo ? -Math.PI / 2 + Math.PI * 0.38 : sec.endA - arcPad;
              if (a1 <= a0) return null;
              const flip = !isSolo && Math.sin(sec.midA) > 0.04;
              const d = flip
                ? describeArc(layout.CX, layout.CY, layout.rLabelText, a1, a0, 0)
                : describeArc(layout.CX, layout.CY, layout.rLabelText, a0, a1, 1);
              return <path key={`lblp-${idx}`} id={`muho-sec-arc-${safeMissionId}-${idx}`} d={d} />;
            })}
          </defs>

          {/* Subtle annular sector wedge highlights on hover */}
          {layout.sectors.map((sec) => {
            if (layout.sectors.length < 2) return null;
            const span = sec.endA - sec.startA;
            const arcPad = Math.min(0.05, span * 0.045);
            const a0 = sec.startA + arcPad;
            const a1 = sec.endA - arcPad;
            if (a1 <= a0) return null;
            const isActiveSector = activeSectorKey === sec.key && !focusAlertsOnly;
            return (
              <path
                key={`wedge-${sec.key}`}
                d={describeAnnularWedge(
                  layout.CX,
                  layout.CY,
                  hubSpokeStartR + 10,
                  layout.rCompass - 3,
                  a0,
                  a1,
                )}
                fill={sec.color}
                fillOpacity={isActiveSector ? 0.065 : 0}
                style={{ transition: 'fill-opacity 0.2s ease' }}
              />
            );
          })}

          {/* Engraved concentric compass rings */}
          <circle
            cx={layout.CX}
            cy={layout.CY}
            r={HUB_RING_R + 16}
            fill="none"
            stroke="var(--border-hairline)"
            strokeDasharray="2 5"
            strokeWidth={0.9}
            opacity={0.75}
          />
          {layout.sectors.length > 0 && (
            <circle
              cx={layout.CX}
              cy={layout.CY}
              r={layout.rLead}
              fill="none"
              stroke="var(--border-hairline)"
              strokeWidth={1}
              opacity={0.85}
            />
          )}
          {layout.hasDescendants && (
            <circle
              cx={layout.CX}
              cy={layout.CY}
              r={layout.rInner}
              fill="none"
              stroke="var(--border-hairline)"
              strokeDasharray="2 6"
              strokeWidth={1}
            />
          )}
          {layout.hasOuterRing && (
            <circle
              cx={layout.CX}
              cy={layout.CY}
              r={layout.rOuter}
              fill="none"
              stroke="var(--border-hairline)"
              strokeDasharray="2 6"
              strokeWidth={1}
            />
          )}
          {/* Outer compass rail connecting all sector arcs */}
          <circle
            cx={layout.CX}
            cy={layout.CY}
            r={layout.rCompass}
            fill="none"
            stroke="var(--border-hairline)"
            strokeWidth={1}
            opacity={0.8}
          />

          {/* Sector-aligned compass ticks */}
          {compassTicks.map((t) => {
            const p0 = polar(layout.CX, layout.CY, t.r0, t.a);
            const p1 = polar(layout.CX, layout.CY, t.r1, t.a);
            return (
              <line
                key={t.key}
                x1={p0.x}
                y1={p0.y}
                x2={p1.x}
                y2={p1.y}
                stroke="var(--border-strong)"
                strokeOpacity={t.opacity}
                strokeWidth={t.w}
                strokeLinecap="round"
              />
            );
          })}

          {/* Radial spokes anchoring every sector lead node to the central hub (even in flat forests) */}
          {layout.sectors.map((sec) => {
            const lead = sec.leadNode;
            if (!lead) return null;
            const isRealChild = Boolean(layout.coreNode && lead.parent === layout.coreNode.id);
            const p0 = polar(layout.CX, layout.CY, hubSpokeStartR, sec.midA);
            const p1 = polar(layout.CX, layout.CY, layout.rLead - leadSpokeEndInset, sec.midA);
            const dim = isDimNode(lead, true);
            const urgentColor =
              lead.status === 'blocked'
                ? STATUS_COLOR.blocked
                : lead.status === 'need_human'
                  ? STATUS_COLOR.need_human
                  : lead.status === 'disconnected'
                    ? STATUS_COLOR.disconnected
                    : lead.status === 'working'
                      ? STATUS_COLOR.working
                      : null;
            const isSectorActive = activeSectorKey === sec.key;
            const strokeColor =
              urgentColor && (isSectorActive || isRealChild)
                ? urgentColor
                : isSectorActive
                  ? sec.color
                  : isRealChild
                    ? 'var(--border-strong)'
                    : 'var(--border-strong)';
            const baseOpacity = isRealChild ? 0.85 : isSectorActive ? 0.72 : 0.34;
            const d = `M${p0.x},${p0.y} L${p1.x},${p1.y}`;
            return (
              <g
                key={`spoke-${sec.key}`}
                style={{
                  opacity: dim ? 0.08 : baseOpacity,
                  transition: 'opacity 0.18s ease',
                }}
              >
                <line
                  x1={p0.x}
                  y1={p0.y}
                  x2={p1.x}
                  y2={p1.y}
                  stroke={strokeColor}
                  strokeWidth={isRealChild || isSectorActive ? 1.4 : 1}
                  strokeLinecap="round"
                  strokeDasharray={!isRealChild || lead.agent === null ? '3 4' : undefined}
                />
                {/* Tiny anchor dots at spoke endpoints for machined precision */}
                <circle cx={p0.x} cy={p0.y} r={1.8} fill={isSectorActive ? sec.color : 'var(--border-strong)'} />
                <circle cx={p1.x} cy={p1.y} r={1.8} fill={urgentColor ?? (isSectorActive ? sec.color : 'var(--border-strong)')} />
                {lead.status === 'working' && !dim && (
                  <circle r={2.6} fill={STATUS_COLOR.working}>
                    <animateMotion dur="2.4s" repeatCount="indefinite" path={d} />
                  </circle>
                )}
              </g>
            );
          })}

          {/* Curved subtree parent->child links (excluding core->lead which use machined radial spokes) */}
          {mission.nodes.map((n) => {
            const pId = n.parent && layout.pos.has(n.parent) ? n.parent : null;
            if (!pId || pId === layout.coreNode?.id) return null;
            const a = layout.pos.get(pId);
            const b = layout.pos.get(n.id);
            if (!a || !b) return null;
            const parentNode = layout.nodeById.get(pId);
            const dim = isDimNode(n, false) && (!parentNode || isDimNode(parentNode, true));
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const cxp = mx + (layout.CX - mx) * 0.2;
            const cyp = my + (layout.CY - my) * 0.2;
            const d = `M${a.x.toFixed(2)},${a.y.toFixed(2)} Q${cxp.toFixed(2)},${cyp.toFixed(2)} ${b.x.toFixed(2)},${b.y.toFixed(2)}`;
            const urgent = n.status === 'blocked' || n.status === 'need_human';
            const stroke =
              n.status === 'blocked'
                ? '#f97316'
                : n.status === 'need_human'
                  ? '#0ea5e9'
                  : n.status === 'disconnected'
                    ? '#f43f5e'
                    : 'var(--edge-default)';
            return (
              <g
                key={`e-${pId}-${n.id}`}
                style={{ opacity: dim ? 0.08 : 0.9, transition: 'opacity 0.18s ease' }}
              >
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={urgent ? 1.4 : 0.95}
                  strokeLinecap="round"
                  strokeDasharray={n.agent === null ? '3 4' : undefined}
                />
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
                d={`M${a.x.toFixed(2)},${a.y.toFixed(2)} Q${layout.CX},${layout.CY} ${b.x.toFixed(2)},${b.y.toFixed(2)}`}
                fill="none"
                stroke="#0ea5e9"
                strokeWidth={1.2}
                strokeDasharray="3 6"
                opacity={dim ? 0.05 : 0.55}
              />
            );
          })}

          {/* Curved outer sector arcs + symmetrically centered labels */}
          {layout.sectors.map((sec, idx) => {
            const span = sec.endA - sec.startA;
            const isSolo = layout.sectors.length === 1;
            const arcPad = isSolo ? 0 : Math.min(0.085, span * 0.08);
            const a0 = isSolo ? -Math.PI / 2 - Math.PI * 0.38 : sec.startA + arcPad;
            const a1 = isSolo ? -Math.PI / 2 + Math.PI * 0.38 : sec.endA - arcPad;
            if (a1 <= a0) return null;
            const d = describeArc(layout.CX, layout.CY, layout.rCompass, a0, a1, 1);
            const count = (sec.leadNode ? 1 : 0) + sec.descendants.length;
            const isSectorActive = activeSectorKey === sec.key;
            const isDimmed =
              (activeSectorKey !== null && !isSectorActive) ||
              (focusAlertsOnly &&
                ![sec.leadNode, ...sec.descendants].some(
                  (n) =>
                    n &&
                    (n.status === 'blocked' || n.status === 'need_human' || n.status === 'disconnected'),
                ));
            const title = formatSectorTitle(sec.label, count);
            return (
              <g
                key={`sec-${sec.key}`}
                style={{
                  opacity: isDimmed ? 0.24 : 1,
                  transition: 'opacity 0.18s ease',
                  pointerEvents: 'stroke',
                  cursor: sec.leadNode ? 'pointer' : 'default',
                }}
                onMouseEnter={() => setHoveredSectorKey(sec.key)}
                onMouseLeave={() => setHoveredSectorKey(null)}
                onClick={() => {
                  if (sec.leadNode) onOpenNodeTab(sec.leadNode.id);
                }}
              >
                {/* Invisible wider hit band for effortless sector hovering */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={28}
                  strokeLinecap="round"
                />
                <path
                  d={d}
                  fill="none"
                  stroke={sec.color}
                  strokeWidth={isSectorActive ? 4 : 3}
                  strokeOpacity={isSectorActive ? 0.95 : 0.62}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-width 0.16s ease, stroke-opacity 0.16s ease' }}
                />
                <text
                  fill={isSectorActive ? 'var(--text-primary)' : 'var(--text-secondary)'}
                  fontSize={10.5}
                  fontWeight={isSectorActive ? 700 : 600}
                  letterSpacing="0.06em"
                  dominantBaseline="central"
                  style={{
                    fontVariantNumeric: 'tabular-nums',
                    transition: 'fill 0.16s ease',
                    pointerEvents: 'auto',
                  }}
                >
                  <textPath
                    href={`#muho-sec-arc-${safeMissionId}-${idx}`}
                    startOffset="50%"
                    textAnchor="middle"
                  >
                    {title}
                  </textPath>
                </text>
              </g>
            );
          })}
        </svg>

        {/* Core breathing halo */}
        <div
          style={{
            position: 'absolute',
            left: layout.CX,
            top: layout.CY,
            width: 152,
            height: 152,
            borderRadius: '999px',
            transform: 'translate(-50%, -50%)',
            background:
              'radial-gradient(circle, color-mix(in oklab, #0ea5e9 18%, transparent) 0%, transparent 68%)',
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
            width: HUB_DIAM,
            height: HUB_DIAM,
            transform: 'translate(-50%, -50%)',
            boxShadow:
              layout.coreNode?.id === selectedNodeId
                ? '0 0 0 1.5px var(--accent-border), 0 8px 24px -6px rgba(0,0,0,0.12)'
                : '0 0 0 1px var(--border-hairline), 0 6px 20px -6px rgba(0,0,0,0.08)',
          }}
          className="flex flex-col items-center justify-center rounded-full bg-surface/95 backdrop-blur-md transition-transform duration-150 cursor-pointer hover:scale-[1.04]"
        >
          <RingSvg stats={layout.allStats} radius={HUB_RING_R} strokeW={HUB_RING_SW} />
          <span className="font-mono-code text-[21px] font-bold leading-none tracking-tight text-primary">
            {donePct}%
          </span>
          <span className="mt-1 font-mono-code text-[9px] font-medium tracking-[0.08em] text-muted">
            {layout.allStats.total} NODES
          </span>
        </button>

        {/* Sector Lead Badges */}
        {layout.sectors.map((sec) => {
          const lead = sec.leadNode;
          if (!lead) return null;
          const p = layout.pos.get(lead.id);
          if (!p) return null;
          const isSingleLead = sec.descendants.length === 0;
          const st = countStatuses(isSingleLead ? [lead] : sec.descendants);
          const alerts = st.blocked + st.need_human + st.disconnected;
          const dim = isDimNode(lead, true);
          const leadColor = colorForNode(lead);
          const isSelected = lead.id === selectedNodeId;
          const isHovered = hoveredId === lead.id || hoveredSectorKey === sec.key;
          const isUrgent =
            lead.status === 'blocked' || lead.status === 'need_human' || lead.status === 'disconnected';
          const badgeAngle = -Math.PI / 4;
          const badgeX = Math.cos(badgeAngle) * LEAD_RING_R;
          const badgeY = Math.sin(badgeAngle) * LEAD_RING_R;

          return (
            <div
              key={`lead-wrap-${lead.id}`}
              style={{
                position: 'absolute',
                left: p.x,
                top: p.y,
                width: LEAD_DIAM,
                height: LEAD_DIAM,
                transform: 'translate(-50%, -50%)',
                opacity: dim ? 0.16 : 1,
                transition: 'opacity 0.18s ease',
              }}
            >
              {/* Soft active halo for urgent / working / hovered single nodes */}
              {(isUrgent || lead.status === 'working' || isHovered) && !dim && (
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: LEAD_DIAM + 22,
                    height: LEAD_DIAM + 22,
                    borderRadius: '999px',
                    transform: 'translate(-50%, -50%)',
                    background: `radial-gradient(circle, color-mix(in oklab, ${
                      isHovered && !isUrgent ? sec.color : leadColor
                    } 24%, transparent) 0%, transparent 72%)`,
                    pointerEvents: 'none',
                  }}
                />
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenNodeTab(lead.id);
                }}
                onMouseEnter={(e) => {
                  setHoveredId(lead.id);
                  setHoveredSectorKey(sec.key);
                  setHoverPos({ x: e.clientX, y: e.clientY });
                }}
                onMouseLeave={() => {
                  setHoveredId(null);
                  setHoveredSectorKey(null);
                }}
                style={{
                  width: LEAD_DIAM,
                  height: LEAD_DIAM,
                  boxShadow: isSelected
                    ? '0 0 0 1.5px var(--accent-border), 0 6px 16px -4px rgba(0,0,0,0.14)'
                    : '0 0 0 1px var(--border-hairline), 0 4px 12px -4px rgba(0,0,0,0.08)',
                }}
                className="relative flex flex-col items-center justify-center rounded-full bg-surface/95 backdrop-blur-md transition-transform duration-150 cursor-pointer hover:scale-[1.07]"
              >
                <RingSvg
                  stats={st}
                  radius={LEAD_RING_R}
                  strokeW={LEAD_RING_SW}
                  showPty
                  dimTrack={lead.status === 'idle' && lead.agent !== null}
                />
                <span className="font-mono-code text-[11.5px] font-bold leading-none tracking-tight text-primary">
                  {nodeCode(lead)}
                </span>
                {!isSingleLead && (
                  <span className="mt-0.5 font-mono-code text-[8.5px] font-medium leading-none text-muted">
                    {sec.descendants.length}
                  </span>
                )}
              </button>

              {/* Alert counter badge tangent to outer ring at -45 deg */}
              {alerts > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    left: `calc(50% + ${badgeX.toFixed(1)}px)`,
                    top: `calc(50% + ${badgeY.toFixed(1)}px)`,
                    transform: 'translate(-50%, -50%)',
                    background:
                      st.blocked > 0
                        ? STATUS_COLOR.blocked
                        : st.disconnected > 0
                          ? STATUS_COLOR.disconnected
                          : STATUS_COLOR.need_human,
                    boxShadow: '0 0 0 2px var(--bg-canvas), 0 2px 6px rgba(0,0,0,0.18)',
                  }}
                  className="pointer-events-none flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 font-mono-code text-[9.5px] font-bold leading-none text-white"
                >
                  {alerts}
                </span>
              )}

              {/* Compact horizontal status micro-caption strictly centered below single-node leads */}
              {isSingleLead && (
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: `calc(50% + ${(LEAD_RING_R + LEAD_RING_SW / 2 + 8).toFixed(1)}px)`,
                    transform: 'translateX(-50%)',
                    pointerEvents: 'none',
                  }}
                  className="flex items-center gap-1 whitespace-nowrap rounded-full bg-canvas px-1.5 py-0.5 font-mono-code text-[9.5px] font-medium leading-none text-secondary"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: leadColor }}
                  />
                  <span>{statusLabel(lead.status, lead.agent === null)}</span>
                </div>
              )}
            </div>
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
                    setHoveredSectorKey(sec.key);
                    setHoverPos({ x: e.clientX, y: e.clientY });
                  }}
                  onMouseLeave={() => {
                    setHoveredId(null);
                    setHoveredSectorKey(null);
                  }}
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
              {statusLabel(hoveredNode.status, hoveredNode.agent === null)}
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

      {/* Bottom-left calm status legend */}
      {legendItems.length > 0 && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-20 hidden sm:flex items-center gap-2.5 rounded-full border border-hairline bg-surface/90 px-3 py-1.5 text-[10.5px] text-secondary shadow-sm backdrop-blur-md">
          {legendItems.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5 font-mono-code">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: item.color }}
              />
              <span className="text-secondary">{item.label}</span>
              <span className="font-semibold text-primary">{item.count}</span>
            </span>
          ))}
        </div>
      )}

      {/* Bottom Zoom Controls (anchored to viewport center) */}
      <div className="pointer-events-auto absolute bottom-3 right-3 z-20 inline-flex items-center gap-0.5 rounded-full border border-hairline bg-surface/90 p-1 shadow-sm backdrop-blur-md">
        <button
          type="button"
          onClick={() => zoomAtCenter(0.82)}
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
          onClick={() => zoomAtCenter(1.22)}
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
