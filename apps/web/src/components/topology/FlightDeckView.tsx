import React, { useMemo, useState } from 'react';
import { Plus, Server, Layers, Grid3X3, Tag } from 'lucide-react';
import { Mission, MuhoNode, nodeDisplayName } from '../../types/muho';
import { shortHost } from '../StatusBadge';

export interface FlightDeckViewProps {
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

function StackBar({ stats, height = 5 }: { stats: StatusCounts; height?: number }) {
  if (stats.total <= 0) {
    return <div className="w-full rounded-full bg-elevated" style={{ height }} />;
  }
  const segs: Array<[number, string]> = [
    [stats.done, STATUS_COLOR.done ?? '#10b981'],
    [stats.working, STATUS_COLOR.working ?? '#eab308'],
    [stats.need_human, STATUS_COLOR.need_human ?? '#0ea5e9'],
    [stats.blocked, STATUS_COLOR.blocked ?? '#f97316'],
    [stats.disconnected, STATUS_COLOR.disconnected ?? '#f43f5e'],
    [stats.idle, 'var(--bg-subtle)'],
  ];
  return (
    <div className="flex w-full gap-px overflow-hidden rounded-full bg-elevated" style={{ height }}>
      {segs.map(([v, col], idx) =>
        v > 0 ? (
          <span
            key={idx}
            style={{ width: `${(v / stats.total) * 100}%`, background: col }}
            className="h-full"
          />
        ) : null,
      )}
    </div>
  );
}

export const FlightDeckView: React.FC<FlightDeckViewProps> = ({
  mission,
  selectedNodeId,
  onOpenNodeTab,
  onOpenSpawnModal,
}) => {
  const [groupBy, setGroupBy] = useState<'tier' | 'machine'>('tier');
  const [density, setDensity] = useState<'matrix' | 'detail'>('matrix');
  const [hoveredSquadKey, setHoveredSquadKey] = useState<string | null>(null);

  const deck = useMemo(() => {
    const nodes = mission.nodes;
    const idSet = new Set(nodes.map((n) => n.id));
    const childrenMap = new Map<string | null, MuhoNode[]>();
    for (const n of nodes) {
      const p = n.parent && n.parent !== n.id && idSet.has(n.parent) ? n.parent : null;
      const arr = childrenMap.get(p) ?? [];
      arr.push(n);
      childrenMap.set(p, arr);
    }

    const roots = childrenMap.get(null) ?? [];
    const singleRoot = roots.length === 1 ? roots[0] ?? null : null;
    const leads = singleRoot ? (childrenMap.get(singleRoot.id) ?? []) : roots;
    const visited = new Set<string>();
    if (singleRoot) visited.add(singleRoot.id);

    const gatherDescendants = (rootId: string): MuhoNode[] => {
      const out: MuhoNode[] = [];
      const queue = [...(childrenMap.get(rootId) ?? [])];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur || visited.has(cur.id)) continue;
        visited.add(cur.id);
        out.push(cur);
        for (const k of childrenMap.get(cur.id) ?? []) {
          if (!visited.has(k.id)) queue.push(k);
        }
      }
      return out;
    };

    const squads = leads.map((lead, idx) => {
      visited.add(lead.id);
      const members = gatherDescendants(lead.id);
      return {
        key: lead.id,
        lead,
        color: SQUAD_COLORS[idx % SQUAD_COLORS.length] ?? '#38bdf8',
        members,
        stats: countStatuses(members.length > 0 ? members : [lead]),
      };
    });

    const orphans = nodes.filter((n) => !visited.has(n.id));
    const byMachineMap = new Map<string, MuhoNode[]>();
    for (const n of nodes) {
      const m = n.hc.machine || 'local';
      const arr = byMachineMap.get(m) ?? [];
      arr.push(n);
      byMachineMap.set(m, arr);
    }
    const machines = Array.from(byMachineMap.entries()).map(([machine, items]) => ({
      machine,
      items,
      stats: countStatuses(items),
    }));

    return {
      singleRoot,
      squads,
      orphans,
      machines,
      allStats: countStatuses(nodes),
    };
  }, [mission.nodes]);

  const renderTile = (n: MuhoNode, squadKey: string | null) => {
    const isUrgent =
      n.status === 'blocked' || n.status === 'need_human' || n.status === 'disconnected';
    const col = colorForNode(n);
    const dim = hoveredSquadKey !== null && squadKey !== null && hoveredSquadKey !== squadKey;
    const isSelected = n.id === selectedNodeId;
    const title = `${nodeDisplayName(n)} · ${shortHost(n.hc.machine)} · ${n.status}`;

    const tintStyle: React.CSSProperties = {
      background: `color-mix(in oklab, ${col} ${isUrgent ? '22%' : n.status === 'idle' ? '10%' : '15%'}, transparent)`,
      borderColor: isSelected
        ? 'var(--accent)'
        : isUrgent
          ? `color-mix(in oklab, ${col} 68%, transparent)`
          : 'transparent',
      opacity: dim ? 0.22 : 1,
    };

    if (density === 'matrix') {
      return (
        <button
          key={n.id}
          type="button"
          title={title}
          onClick={() => onOpenNodeTab(n.id)}
          onMouseEnter={() => squadKey && setHoveredSquadKey(squadKey)}
          onMouseLeave={() => setHoveredSquadKey(null)}
          style={tintStyle}
          className={`flex h-8 w-8 items-center justify-center border transition-all cursor-pointer hover:scale-110 ${
            n.agent === null ? 'rounded-md' : 'rounded-lg'
          }`}
        >
          {isUrgent ? (
            <span className="text-[11px] font-bold" style={{ color: col }}>
              {n.status === 'need_human' ? '?' : '!'}
            </span>
          ) : n.status === 'working' ? (
            <span
              className="h-2 w-2 rounded-full muho-pulse-dot"
              style={{ background: col }}
            />
          ) : (
            <span
              className={`h-1.5 w-1.5 ${n.agent === null ? 'rounded-[1px]' : 'rounded-full'}`}
              style={{ background: col, opacity: n.status === 'idle' ? 0.6 : 0.95 }}
            />
          )}
        </button>
      );
    }

    return (
      <button
        key={n.id}
        type="button"
        title={title}
        onClick={() => onOpenNodeTab(n.id)}
        onMouseEnter={() => squadKey && setHoveredSquadKey(squadKey)}
        onMouseLeave={() => setHoveredSquadKey(null)}
        style={tintStyle}
        className="inline-flex h-8 max-w-[144px] items-center gap-1.5 rounded-lg border px-2.5 text-left transition-all cursor-pointer hover:-translate-y-0.5"
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 ${n.agent === null ? 'rounded-[1px]' : 'rounded-full'} ${
            n.status === 'working' ? 'muho-pulse-dot' : ''
          }`}
          style={{ background: col }}
        />
        <span className="truncate font-mono-code text-[11px] font-medium text-primary">
          {nodeDisplayName(n)}
        </span>
      </button>
    );
  };

  const donePct =
    deck.allStats.total > 0 ? Math.round((deck.allStats.done / deck.allStats.total) * 100) : 0;

  return (
    <div className="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden bg-canvas">
      {/* Calm deck header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-canvas px-4 py-2 pl-48">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-hairline bg-elevated p-0.5">
            <button
              type="button"
              onClick={() => setGroupBy('tier')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                groupBy === 'tier'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <Layers className="h-3 w-3" />
              <span>按层级</span>
            </button>
            <button
              type="button"
              onClick={() => setGroupBy('machine')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                groupBy === 'machine'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <Server className="h-3 w-3" />
              <span>按机器</span>
            </button>
          </div>

          <div className="inline-flex rounded-lg border border-hairline bg-elevated p-0.5">
            <button
              type="button"
              onClick={() => setDensity('matrix')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                density === 'matrix'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <Grid3X3 className="h-3 w-3" />
              <span>热力矩阵</span>
            </button>
            <button
              type="button"
              onClick={() => setDensity('detail')}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                density === 'detail'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <Tag className="h-3 w-3" />
              <span>磁贴标签</span>
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpenSpawnModal(null)}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-strong bg-surface px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
        >
          <Plus className="h-3 w-3" />
          <span>添加节点</span>
        </button>
      </div>

      {/* Scrollable Deck Content */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 space-y-4">
        {groupBy === 'machine' ? (
          deck.machines.map((m) => (
            <section
              key={m.machine}
              className="rounded-2xl border border-hairline bg-rail/60 p-4"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[9.5px] font-semibold uppercase tracking-wider text-muted">
                    HOST
                  </span>
                  <span className="font-mono-code text-[13px] font-semibold text-primary">
                    {shortHost(m.machine)}
                  </span>
                  <span className="font-mono-code text-[11px] text-muted">
                    {m.items.length} nodes
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-32">
                    <StackBar stats={m.stats} height={6} />
                  </div>
                  <span className="font-mono-code text-[10.5px] text-muted">
                    {m.stats.done}/{m.stats.total} done
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {m.items.map((n) => renderTile(n, null))}
              </div>
            </section>
          ))
        ) : (
          <>
            {/* Command & Leads Band */}
            <section className="rounded-2xl border border-hairline bg-rail/60 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[9.5px] font-semibold uppercase tracking-wider text-muted">
                    COMMAND
                  </span>
                  <span className="text-[13px] font-semibold text-primary">指挥与小队 Lead</span>
                  <span className="font-mono-code text-[11px] text-muted">
                    {(deck.singleRoot ? 1 : 0) + deck.squads.length}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-36">
                    <StackBar stats={deck.allStats} height={6} />
                  </div>
                  <span className="font-mono-code text-[10.5px] text-muted">
                    全局 {donePct}% 完成
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {deck.singleRoot && (
                  <button
                    type="button"
                    onClick={() => deck.singleRoot && onOpenNodeTab(deck.singleRoot.id)}
                    style={{ borderLeftColor: 'var(--accent)' }}
                    className={`relative overflow-hidden rounded-xl border border-l-[3px] bg-surface px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all cursor-pointer hover:-translate-y-0.5 ${
                      deck.singleRoot.id === selectedNodeId
                        ? 'border-accent'
                        : 'border-hairline hover:border-strong'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-semibold text-primary">
                        {nodeDisplayName(deck.singleRoot)}
                      </span>
                      <span className="shrink-0 font-mono-code text-[10px] text-muted">
                        {nodeCode(deck.singleRoot)} · {deck.allStats.total}
                      </span>
                    </div>
                    <div className="mt-2">
                      <StackBar stats={deck.allStats} height={4} />
                    </div>
                  </button>
                )}
                {deck.squads.map((sq) => {
                  const alerts =
                    sq.stats.blocked + sq.stats.need_human + sq.stats.disconnected;
                  const dim = hoveredSquadKey !== null && hoveredSquadKey !== sq.key;
                  return (
                    <button
                      key={sq.key}
                      type="button"
                      onClick={() => onOpenNodeTab(sq.lead.id)}
                      onMouseEnter={() => setHoveredSquadKey(sq.key)}
                      onMouseLeave={() => setHoveredSquadKey(null)}
                      style={{
                        borderLeftColor: sq.color,
                        opacity: dim ? 0.28 : 1,
                      }}
                      className={`relative overflow-hidden rounded-xl border border-l-[3px] bg-surface px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all cursor-pointer hover:-translate-y-0.5 ${
                        sq.lead.id === selectedNodeId
                          ? 'border-accent'
                          : 'border-hairline hover:border-strong'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-semibold text-primary">
                          {nodeDisplayName(sq.lead)}
                        </span>
                        <span className="shrink-0 font-mono-code text-[10px] font-medium text-muted">
                          {alerts > 0 ? (
                            <span
                              style={{
                                color:
                                  sq.stats.blocked > 0
                                    ? '#f97316'
                                    : sq.stats.disconnected > 0
                                      ? '#f43f5e'
                                      : '#0ea5e9',
                              }}
                              className="font-semibold"
                            >
                              !{alerts}
                            </span>
                          ) : (
                            sq.members.length || nodeCode(sq.lead)
                          )}
                        </span>
                      </div>
                      <div className="mt-2">
                        <StackBar stats={sq.stats} height={4} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Execution Pool Grouped by Squad */}
            {(deck.squads.some((s) => s.members.length > 0) || deck.orphans.length > 0) && (
              <section className="rounded-2xl border border-hairline bg-rail/60 p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[9.5px] font-semibold uppercase tracking-wider text-muted">
                      EXECUTION
                    </span>
                    <span className="text-[13px] font-semibold text-primary">
                      分小队执行池（Agents + PTY）
                    </span>
                  </div>
                  <span className="text-[11px] text-muted">悬停卡片或磁贴联动高亮小队</span>
                </div>

                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {deck.squads
                    .filter((s) => s.members.length > 0)
                    .map((sq) => {
                      const dim = hoveredSquadKey !== null && hoveredSquadKey !== sq.key;
                      const pct =
                        sq.stats.total > 0
                          ? Math.round((sq.stats.done / sq.stats.total) * 100)
                          : 0;
                      return (
                        <div
                          key={`pool-${sq.key}`}
                          onMouseEnter={() => setHoveredSquadKey(sq.key)}
                          onMouseLeave={() => setHoveredSquadKey(null)}
                          style={{ opacity: dim ? 0.3 : 1 }}
                          className={`rounded-xl border bg-surface/80 p-3 transition-all ${
                            hoveredSquadKey === sq.key
                              ? 'border-strong shadow-sm'
                              : 'border-hairline'
                          }`}
                        >
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-primary">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ background: sq.color }}
                              />
                              <span className="truncate">{nodeDisplayName(sq.lead)}</span>
                              <span className="font-mono-code text-[10.5px] font-normal text-muted">
                                {sq.members.length}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono-code text-[10.5px] text-muted">
                              {sq.stats.blocked > 0 && (
                                <span className="mr-2 font-semibold text-orange-500">
                                  !{sq.stats.blocked}
                                </span>
                              )}
                              {sq.stats.need_human > 0 && (
                                <span className="mr-2 font-semibold text-sky-500">
                                  ?{sq.stats.need_human}
                                </span>
                              )}
                              {pct}%
                            </span>
                          </div>
                          <div className="mb-2.5">
                            <StackBar stats={sq.stats} height={4} />
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {sq.members.map((m) => renderTile(m, sq.key))}
                          </div>
                        </div>
                      );
                    })}

                  {deck.orphans.length > 0 && (
                    <div className="rounded-xl border border-hairline bg-surface/80 p-3">
                      <div className="mb-2 text-[12px] font-semibold text-primary">
                        其他节点 ({deck.orphans.length})
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {deck.orphans.map((m) => renderTile(m, null))}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};
