import React from 'react';
import {
  getCachedDesktopBridge,
  getRuntimeServerDisplayName,
  isRemoteServerContext,
} from '../utils/desktopBridge';
import { NodeStatus, ReconcileState } from '../types/muho';

export const STATUS_DOT_META: Record<
  NodeStatus,
  { color: string; label: string; pulse?: boolean }
> = {
  working: {
    color: 'bg-sky-500 dark:bg-sky-400 text-sky-500 dark:text-sky-400',
    label: 'working',
    pulse: true,
  },
  need_human: {
    color: 'bg-amber-500 dark:bg-amber-400 text-amber-500 dark:text-amber-400',
    label: 'need_human',
    pulse: true,
  },
  blocked: {
    color: 'bg-amber-500 text-amber-500',
    label: 'blocked',
    pulse: true,
  },
  idle: {
    color: 'bg-zinc-400 dark:bg-zinc-500 text-zinc-400',
    label: 'idle',
  },
  done: {
    color: 'bg-emerald-500 dark:bg-emerald-400 text-emerald-500',
    label: 'done',
  },
  disconnected: {
    color: 'bg-rose-500 dark:bg-rose-400 text-rose-500',
    label: 'disconnected',
  },
};

export const StatusDot: React.FC<{
  status: NodeStatus;
  size?: 'sm' | 'md';
  title?: string;
}> = ({ status, size = 'md', title }) => {
  const meta = STATUS_DOT_META[status] ?? STATUS_DOT_META.idle;
  const dim = size === 'sm' ? 'h-1.5 w-1.5' : 'h-2 w-2';
  return (
    <span
      title={title ?? meta.label}
      className={`relative inline-block shrink-0 rounded-full ${dim} ${meta.color} ${
        meta.pulse ? 'status-pulse' : ''
      }`}
    />
  );
};

interface StatusBadgeProps {
  status: NodeStatus;
  compact?: boolean;
}

const STATUS_PILL_CLASS: Record<NodeStatus, string> = {
  working: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25',
  need_human: 'bg-amber-500/14 text-amber-800 dark:text-amber-300 border-amber-500/30',
  blocked: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35',
  idle: 'bg-zinc-500/10 text-zinc-700 dark:text-zinc-400 border-zinc-500/20',
  done: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  disconnected: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, compact }) => {
  const meta = STATUS_DOT_META[status] ?? {
    ...STATUS_DOT_META.idle,
    label: String(status || 'unknown'),
  };
  const pillCls = STATUS_PILL_CLASS[status] ?? STATUS_PILL_CLASS.idle;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-mono-code font-medium tracking-tight ${
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
      } ${pillCls}`}
    >
      <StatusDot status={status} size="sm" />
      <span>{meta.label}</span>
    </span>
  );
};

export const MachinePill: React.FC<{ machine: string; offline?: boolean }> = ({
  machine,
  offline,
}) => {
  const isLocal = machine === 'local';
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-mono-code text-[10px] font-medium border ${
        offline
          ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
          : isLocal
          ? 'bg-zinc-500/10 text-zinc-700 dark:text-zinc-300 border-zinc-500/20'
          : 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25'
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          offline ? 'bg-rose-500' : isLocal ? 'bg-zinc-400' : 'bg-sky-500 dark:bg-sky-400'
        }`}
      />
      {machine}
    </span>
  );
};

const RECONCILE_META: Record<
  Exclude<ReconcileState, 'synced'>,
  { label: string; cls: string }
> = {
  stopped: {
    label: 'stopped',
    cls: 'bg-rose-500/14 text-rose-700 dark:text-rose-300 border-rose-500/30',
  },
  drifted: {
    label: 'drifted',
    cls: 'bg-amber-500/14 text-amber-800 dark:text-amber-300 border-amber-500/30',
  },
  machine_offline: {
    label: 'offline',
    cls: 'bg-rose-500/14 text-rose-700 dark:text-rose-300 border-rose-500/35',
  },
  missing: {
    label: 'missing',
    cls: 'bg-amber-500/14 text-amber-800 dark:text-amber-300 border-amber-500/30',
  },
  orphaned: {
    label: 'orphaned',
    cls: 'bg-violet-500/14 text-violet-700 dark:text-violet-300 border-violet-500/30',
  },
};

export const ReconcileStateBadge: React.FC<{ state: ReconcileState }> = ({ state }) => {
  if (state === 'synced') return null;
  const m = RECONCILE_META[state] ?? {
    label: String(state || 'unknown'),
    cls: 'bg-zinc-500/14 text-zinc-700 dark:text-zinc-300 border-zinc-500/30',
  };
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 font-mono-code text-[10px] font-medium ${m.cls}`}
    >
      {m.label}
    </span>
  );
};

export function shortHost(machine: string): string {
  if (machine === 'local' && isRemoteServerContext()) {
    const bridge = getCachedDesktopBridge();
    const label =
      bridge?.activeServerName ||
      bridge?.activeServerId ||
      getRuntimeServerDisplayName() ||
      'Remote';
    return `${label} (Server)`;
  }
  return machine.split('.')[0] ?? machine;
}
