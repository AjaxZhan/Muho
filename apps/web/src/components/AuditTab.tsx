import { tr } from '../i18n';
import React, { useMemo, useState } from 'react';
import {
  Search,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  X,
} from 'lucide-react';
import { AuditEvent, DeliveryType, Mission } from '../types/muho';
import { Select } from './Select';

interface AuditTabProps {
  mission: Mission;
  onJumpToNode: (nodeId: string) => void;
}

const DELIVERY_META: Record<
  DeliveryType,
  { label: string; dot: string; badge: string }
> = {
  delegate: {
    get label() { return tr('委托'); },
    dot: 'bg-sky-500',
    badge: 'text-sky-700 dark:text-sky-300 bg-sky-500/12 border-sky-500/25',
  },
  queued: {
    get label() { return tr('排队'); },
    dot: 'bg-violet-500',
    badge: 'text-violet-700 dark:text-violet-300 bg-violet-500/12 border-violet-500/25',
  },
  delivered: {
    get label() { return tr('直达'); },
    dot: 'bg-emerald-500',
    badge: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border-emerald-500/25',
  },
  steer: {
    label: 'Steer',
    dot: 'bg-amber-500',
    badge: 'text-amber-800 dark:text-amber-300 bg-amber-500/14 border-amber-500/30',
  },
  kanban: {
    get label() { return tr('看板'); },
    dot: 'bg-zinc-400',
    badge: 'text-zinc-700 dark:text-zinc-300 bg-zinc-500/12 border-zinc-500/25',
  },
  reconcile: {
    get label() { return tr('对齐'); },
    dot: 'bg-cyan-500',
    badge: 'text-cyan-800 dark:text-cyan-300 bg-cyan-500/12 border-cyan-500/25',
  },
  system: {
    get label() { return tr('系统'); },
    dot: 'bg-slate-400',
    badge: 'text-slate-700 dark:text-slate-300 bg-slate-500/12 border-slate-500/25',
  },
};

export const AuditTab: React.FC<AuditTabProps> = ({ mission, onJumpToNode }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [senderFilter, setSenderFilter] = useState<string>('ALL');
  const [receiverFilter, setReceiverFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const senders = useMemo(
    () => Array.from(new Set(mission.auditEvents.map((e) => e.from))),
    [mission.auditEvents]
  );
  const receivers = useMemo(
    () => Array.from(new Set(mission.auditEvents.map((e) => e.to))),
    [mission.auditEvents]
  );

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mission.auditEvents.filter((ev) => {
      if (senderFilter !== 'ALL' && ev.from !== senderFilter) return false;
      if (receiverFilter !== 'ALL' && ev.to !== receiverFilter) return false;
      if (typeFilter !== 'ALL' && ev.deliveryType !== typeFilter) return false;
      if (q) {
        const hay = `${ev.from} ${ev.to} ${ev.summary} ${JSON.stringify(ev.payload)} ${ev.hcTrace.action}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mission.auditEvents, searchQuery, senderFilter, receiverFilter, typeFilter]);

  const toggleExpand = (ev: AuditEvent) => {
    setExpandedId((prev) => (prev === ev.id ? null : ev.id));
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Single calm filter toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface/60 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <button
            onClick={() => setTypeFilter('ALL')}
            className={`rounded-full border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
              typeFilter === 'ALL'
                ? 'border-accent bg-accent-soft text-primary'
                : 'border-hairline bg-surface text-secondary hover:text-primary'
            }`}
          >
            {tr('全部')} {mission.auditEvents.length}
          </button>
          {(Object.keys(DELIVERY_META) as DeliveryType[]).map((t) => {
            const count = mission.auditEvents.filter((e) => e.deliveryType === t).length;
            const active = typeFilter === t;
            const meta = DELIVERY_META[t];
            return (
              <button
                key={t}
                onClick={() => setTypeFilter(active ? 'ALL' : t)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                  active
                    ? meta.badge
                    : 'border-hairline bg-surface text-secondary hover:text-primary'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                <span>{meta.label}</span>
                <span className="font-mono-code text-[10px] opacity-70">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 text-[11.5px]">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3 w-3 text-muted" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr('搜索记录…')}
              className="h-7 w-40 sm:w-48 rounded-lg border border-hairline bg-surface pl-7 pr-6 text-[11.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-muted hover:text-primary cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <Select
            size="sm"
            mono
            value={senderFilter}
            options={[
              { value: 'ALL', label: tr('from: 全部') },
              ...senders.map((s) => ({ value: s, label: s })),
            ]}
            onChange={setSenderFilter}
            align="right"
            className="min-w-[104px]"
          />

          <Select
            size="sm"
            mono
            value={receiverFilter}
            options={[
              { value: 'ALL', label: tr('to: 全部') },
              ...receivers.map((r) => ({ value: r, label: r })),
            ]}
            onChange={setReceiverFilter}
            align="right"
            className="min-w-[96px]"
          />
        </div>
      </div>

      {/* Calm scannable list */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="mx-auto max-w-5xl rounded-xl border border-hairline bg-surface divide-y divide-[var(--border-hairline)] overflow-hidden">
          {filteredEvents.length === 0 ? (
            <div className="p-8 text-center text-[12.5px] text-muted">{tr('无匹配记录')}</div>
          ) : (
            filteredEvents.map((ev) => {
              const meta = DELIVERY_META[ev.deliveryType];
              const expanded = expandedId === ev.id;
              const jumpNodeId =
                ev.relatedNodeId && mission.nodes.some((n) => n.id === ev.relatedNodeId)
                  ? ev.relatedNodeId
                  : null;

              return (
                <div key={ev.id}>
                  <button
                    onClick={() => toggleExpand(ev)}
                    className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-elevated/40 transition-colors cursor-pointer"
                  >
                    <span className="text-muted shrink-0">
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </span>

                    <span className="w-14 shrink-0 font-mono-code text-[10.5px] text-muted">
                      {ev.timestamp}
                    </span>

                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`}
                      title={meta.label}
                    />

                    <div className="flex items-center gap-1 shrink-0 font-mono-code text-[11px] w-48 truncate">
                      <span className="text-primary font-medium truncate">{ev.from}</span>
                      <ArrowRight className="h-3 w-3 text-muted shrink-0" />
                      <span className="text-secondary truncate">{ev.to}</span>
                    </div>

                    <span className="min-w-0 flex-1 truncate text-[12px] text-secondary">
                      {ev.summary}
                    </span>

                    <span
                      className={`hidden sm:inline-flex shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium ${meta.badge}`}
                    >
                      {meta.label}
                    </span>
                  </button>

                  {expanded && (
                    <div className="border-t border-hairline bg-elevated/30 px-5 py-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[12px] font-medium text-primary">{ev.summary}</div>
                        {jumpNodeId && (
                          <button
                            onClick={() => onJumpToNode(jumpNodeId)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline cursor-pointer shrink-0"
                          >
                            <ExternalLink className="h-3 w-3" />
                            {jumpNodeId}
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                        <pre className="rounded-lg border border-hairline bg-terminal p-3 font-mono-code text-[11px] leading-relaxed text-zinc-200 overflow-x-auto">
                          {JSON.stringify(ev.payload, null, 2)}
                        </pre>

                        <div className="rounded-lg border border-hairline bg-surface p-3 grid grid-cols-[80px_1fr] gap-y-1.5 font-mono-code text-[11px]">
                          <span className="text-muted">machine</span>
                          <span className="text-primary">{ev.hcTrace.machine}</span>
                          <span className="text-muted">pane</span>
                          <span className="text-secondary">{ev.hcTrace.pane}</span>
                          <span className="text-muted">state</span>
                          <span className="text-primary">{ev.hcTrace.statusAtSend}</span>
                          <span className="text-muted">action</span>
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {ev.hcTrace.action}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
