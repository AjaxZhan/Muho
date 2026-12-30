import { getLocale, tr } from '../i18n';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity24hBucket, Activity24hSummary, Mission } from '../types/muho';
import { daemonApi } from '../api/daemonClient';

const HOUR_MS = 3_600_000;
export const ACTIVITY_REFRESH_INTERVAL_MS = 30_000;
export const ACTIVITY_LIVE_DEBOUNCE_MS = 1_500;

export interface Activity24hRefreshControllerOptions {
  fetchActivity: () => Promise<unknown>;
  onSuccess: (summary: Activity24hSummary) => void;
  onError?: (err: unknown) => void;
  isHidden?: () => boolean;
  intervalMs?: number;
  debounceMs?: number;
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  now?: () => number;
}

export interface Activity24hRefreshController {
  start: () => void;
  scheduleDebouncedRefresh: () => void;
  handleVisibilityChange: () => void;
  dispose: () => void;
}

export function createActivity24hRefreshController(
  options: Activity24hRefreshControllerOptions,
): Activity24hRefreshController {
  const isHidden =
    options.isHidden ??
    (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const intervalMs = options.intervalMs ?? ACTIVITY_REFRESH_INTERVAL_MS;
  const debounceMs = options.debounceMs ?? ACTIVITY_LIVE_DEBOUNCE_MS;
  const setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));
  const setIntervalFn = options.setIntervalFn ?? ((cb, ms) => globalThis.setInterval(cb, ms));
  const clearIntervalFn = options.clearIntervalFn ?? ((id) => globalThis.clearInterval(id));
  const now = options.now ?? (() => Date.now());

  let disposed = false;
  let inFlight = false;
  let pendingFollowUp = false;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
      debounceTimer = null;
    }
  };

  const runFetch = (queueIfInFlight: boolean) => {
    if (disposed || isHidden()) return;
    if (inFlight) {
      if (queueIfInFlight) {
        pendingFollowUp = true;
      }
      return;
    }
    inFlight = true;
    pendingFollowUp = false;
    let req: Promise<unknown>;
    try {
      req = Promise.resolve(options.fetchActivity());
    } catch (err) {
      req = Promise.reject(err);
    }
    req
      .then((res) => {
        if (disposed) return;
        options.onSuccess(normalizeActivity24h(res, now()));
      })
      .catch((err: unknown) => {
        if (disposed) return;
        options.onError?.(err);
      })
      .finally(() => {
        inFlight = false;
        if (!disposed && pendingFollowUp && !isHidden()) {
          pendingFollowUp = false;
          runFetch(false);
        }
      });
  };

  return {
    start() {
      if (disposed) return;
      if (!isHidden()) {
        runFetch(false);
      }
      if (intervalTimer === null && intervalMs > 0) {
        intervalTimer = setIntervalFn(() => {
          if (disposed || isHidden()) return;
          runFetch(false);
        }, intervalMs);
      }
    },

    scheduleDebouncedRefresh() {
      if (disposed) return;
      clearDebounce();
      debounceTimer = setTimeoutFn(() => {
        debounceTimer = null;
        if (disposed || isHidden()) return;
        runFetch(true);
      }, debounceMs);
    },

    handleVisibilityChange() {
      if (disposed || isHidden()) return;
      clearDebounce();
      runFetch(true);
    },

    dispose() {
      disposed = true;
      pendingFollowUp = false;
      clearDebounce();
      if (intervalTimer !== null) {
        clearIntervalFn(intervalTimer);
        intervalTimer = null;
      }
    },
  };
}

interface Activity24hWidgetProps {
  missions: Mission[];
  activeMissionId?: string;
  liveMode?: boolean;
  compact?: boolean;
}

export function buildEmptyActivity24h(nowTs = Date.now(), missionId: string | null = null): Activity24hSummary {
  const currentBucket = Math.floor(nowTs / HOUR_MS) * HOUR_MS;
  const windowStartTs = currentBucket - 23 * HOUR_MS;
  const buckets: Activity24hBucket[] = [];
  for (let i = 0; i < 24; i += 1) {
    buckets.push({
      bucketTs: windowStartTs + i * HOUR_MS,
      busyMs: 0,
      runs: 0,
      retries: 0,
      errors: 0,
      events: 0,
      score: 0,
    });
  }
  return {
    windowStartTs,
    windowEndTs: currentBucket + HOUR_MS,
    generatedAt: nowTs,
    missionId,
    totals: {
      busyMs: 0,
      runs: 0,
      retries: 0,
      errors: 0,
      events: 0,
      activeHours: 0,
    },
    buckets,
  };
}

export function normalizeActivity24h(raw: unknown, nowTs = Date.now()): Activity24hSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return buildEmptyActivity24h(nowTs);
  }
  const obj = raw as Record<string, unknown>;
  const rawBuckets = Array.isArray(obj.buckets) ? obj.buckets : [];
  const base = buildEmptyActivity24h(
    nowTs,
    typeof obj.missionId === 'string' && obj.missionId.trim() ? obj.missionId.trim() : null,
  );

  const buckets: Activity24hBucket[] =
    rawBuckets.length === 24
      ? rawBuckets.map((entry, idx) => {
          const item =
            entry && typeof entry === 'object' && !Array.isArray(entry)
              ? (entry as Record<string, unknown>)
              : {};
          const fallbackBucket = base.buckets[idx]?.bucketTs ?? base.windowStartTs + idx * HOUR_MS;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
          return {
            bucketTs:
              typeof item.bucketTs === 'number' && Number.isFinite(item.bucketTs)
                ? item.bucketTs
                : fallbackBucket,
            busyMs: num(item.busyMs),
            runs: num(item.runs),
            retries: num(item.retries),
            errors: num(item.errors),
            events: num(item.events),
            score: num(item.score),
          };
        })
      : base.buckets;

  let busyMs = 0;
  let runs = 0;
  let retries = 0;
  let errors = 0;
  let events = 0;
  let activeHours = 0;
  for (const b of buckets) {
    busyMs += b.busyMs;
    runs += b.runs;
    retries += b.retries;
    errors += b.errors;
    events += b.events;
    if (b.score > 0 || b.busyMs > 0 || b.runs > 0 || b.events > 0) activeHours += 1;
  }

  return {
    windowStartTs:
      typeof obj.windowStartTs === 'number' && Number.isFinite(obj.windowStartTs)
        ? obj.windowStartTs
        : base.windowStartTs,
    windowEndTs:
      typeof obj.windowEndTs === 'number' && Number.isFinite(obj.windowEndTs)
        ? obj.windowEndTs
        : base.windowEndTs,
    generatedAt:
      typeof obj.generatedAt === 'number' && Number.isFinite(obj.generatedAt)
        ? obj.generatedAt
        : nowTs,
    missionId: base.missionId,
    totals: {
      busyMs,
      runs,
      retries,
      errors,
      events,
      activeHours,
    },
    buckets,
  };
}

export function formatActiveDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m';
  if (ms < 60_000) return '<1m';
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function padHour(ts: number): string {
  const h = new Date(ts).getHours();
  return h < 10 ? `0${h}` : String(h);
}

function formatHourRange(bucketTs: number): string {
  return `${padHour(bucketTs)}:00 – ${padHour(bucketTs + HOUR_MS)}:00`;
}

export const Activity24hWidget: React.FC<Activity24hWidgetProps> = ({
  missions,
  activeMissionId,
  liveMode = false,
  compact = false,
}) => {
  const [scopeMissionOnly, setScopeMissionOnly] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [compactHovered, setCompactHovered] = useState(false);
  const [compactPinned, setCompactPinned] = useState(false);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const compactContainerRef = useRef<HTMLDivElement>(null);
  const [summary, setSummary] = useState<Activity24hSummary>(() => buildEmptyActivity24h());
  const [backendMissing, setBackendMissing] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    return () => {
      if (hoverOpenTimerRef.current !== null) window.clearTimeout(hoverOpenTimerRef.current);
      if (hoverCloseTimerRef.current !== null) window.clearTimeout(hoverCloseTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!compactPinned) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!compactContainerRef.current?.contains(event.target as Node)) {
        setCompactPinned(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCompactPinned(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [compactPinned]);

  const effectiveMissionId =
    scopeMissionOnly && activeMissionId && activeMissionId.trim()
      ? activeMissionId.trim()
      : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset mission-scoped filter if user navigates away from a mission
  useEffect(() => {
    if (!activeMissionId && scopeMissionOnly) {
      setScopeMissionOnly(false);
    }
  }, [activeMissionId, scopeMissionOnly]);

  // Live signature so transitions (idle <-> working / error) refresh the chart promptly
  const liveSignature = useMemo(() => {
    let working = 0;
    let blocked = 0;
    let total = 0;
    for (const m of missions) {
      if (effectiveMissionId && m.id !== effectiveMissionId) continue;
      for (const n of m.nodes) {
        total += 1;
        if (n.status === 'working') working += 1;
        else if (n.status === 'blocked') blocked += 1;
      }
    }
    return `${working}:${blocked}:${total}`;
  }, [missions, effectiveMissionId]);

  const controllerRef = useRef<Activity24hRefreshController | null>(null);
  const liveSignatureInitializedRef = useRef(false);

  useEffect(() => {
    if (!liveMode) {
      controllerRef.current?.dispose();
      controllerRef.current = null;
      liveSignatureInitializedRef.current = false;
      setBackendMissing(false);
      setSummary(buildEmptyActivity24h(Date.now(), effectiveMissionId));
      return;
    }

    const controller = createActivity24hRefreshController({
      fetchActivity: () => daemonApi.getActivity24h(effectiveMissionId),
      onSuccess: (nextSummary) => {
        if (!mountedRef.current) return;
        setBackendMissing(false);
        setSummary(nextSummary);
      },
      onError: (err) => {
        if (!mountedRef.current) return;
        if ((err as { status?: number } | null)?.status === 404) {
          setBackendMissing(true);
        }
        // Keep last good rollup snapshot on transient network hiccups
      },
      isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
      intervalMs: ACTIVITY_REFRESH_INTERVAL_MS,
      debounceMs: ACTIVITY_LIVE_DEBOUNCE_MS,
    });

    controllerRef.current = controller;
    liveSignatureInitializedRef.current = false;
    controller.start();

    const onVisibilityChange = () => {
      controller.handleVisibilityChange();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [liveMode, effectiveMissionId]);

  useEffect(() => {
    if (!liveMode) return;
    if (!liveSignatureInitializedRef.current) {
      liveSignatureInitializedRef.current = true;
      return;
    }
    controllerRef.current?.scheduleDebouncedRefresh();
  }, [liveMode, effectiveMissionId, liveSignature]);

  const liveCounts = useMemo(() => {
    let working = 0;
    let attention = 0;
    for (const m of missions) {
      if (effectiveMissionId && m.id !== effectiveMissionId) continue;
      for (const n of m.nodes) {
        if (n.status === 'working') working += 1;
        else if (n.status === 'blocked') attention += 1;
      }
    }
    return { working, attention };
  }, [missions, effectiveMissionId]);

  const totalAlerts = summary.totals.retries + summary.totals.errors;

  const healthMeta = useMemo(() => {
    if (liveCounts.attention > 0) {
      return {
        label: tr('{0} 个受阻', liveCounts.attention),
        dot: 'bg-rose-500',
        text: 'text-rose-600 dark:text-rose-400',
      };
    }
    if (summary.totals.errors > 0 || summary.totals.retries >= 5) {
      return {
        label: tr('运行异常'),
        dot: 'bg-[#c49257] dark:bg-[#d6a163]',
        text: 'text-[#9e6f35] dark:text-[#e0b276]',
      };
    }
    if (liveCounts.working > 0) {
      return {
        label: tr('{0} 个活跃', liveCounts.working),
        dot: 'bg-[#4f7261] dark:bg-[#73a28c] animate-pulse',
        text: 'text-[#425f51] dark:text-[#8eb9a4]',
      };
    }
    return {
      label: tr('运行正常'),
      dot: 'bg-[#4f7261] dark:bg-[#73a28c]',
      text: 'text-[#425f51] dark:text-[#8eb9a4]',
    };
  }, [getLocale(), liveCounts.attention, liveCounts.working, summary.totals.errors, summary.totals.retries]);

  const maxScore = useMemo(() => {
    let max = 0;
    for (const b of summary.buckets) {
      const s = b.score > 0 ? b.score : b.busyMs / 60_000 + b.runs * 0.5 + b.events * 0.1;
      if (s > max) max = s;
    }
    return max;
  }, [summary.buckets]);

  const hoveredBucket =
    hoveredIdx !== null ? (summary.buckets[hoveredIdx] ?? null) : null;

  const labelIndices = [0, 6, 12, 18, 23];

  const runs = tr('{0} 次运行', summary.totals.runs);
  const leftSummaryLabel = summary.totals.busyMs >= 60_000
    ? `${formatActiveDuration(summary.totals.busyMs)} · ${runs}`
    : runs;
  const rightSummaryLabel = tr('{0} 次重试', totalAlerts);

  const canToggleScope = Boolean(activeMissionId && activeMissionId.trim());

  const showCompactPopover = compact && (compactHovered || compactPinned);

  const handleCompactEnter = () => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    if (compactHovered) return;
    hoverOpenTimerRef.current = window.setTimeout(() => {
      hoverOpenTimerRef.current = null;
      setCompactHovered(true);
    }, 140);
  };

  const handleCompactLeave = () => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setCompactHovered(false);
      setHoveredIdx(null);
    }, 180);
  };

  const renderChartBody = () => (
    <>
      {/* 24-Bar Activity Chart */}
      <div
        className="activity-chart mt-2.5 flex h-[40px] items-end gap-[3px]"
        aria-label={tr('过去 24 小时活跃度')}
      >
        {summary.buckets.map((bucket, idx) => {
          const effScore =
            bucket.score > 0
              ? bucket.score
              : bucket.busyMs / 60_000 + bucket.runs * 0.5 + bucket.events * 0.1;
          const isZero = effScore <= 0;
          const heightPct = isZero || maxScore <= 0 ? 0 : Math.min(100, (effScore / maxScore) * 100);
          const heightPx = isZero ? 3 : Math.max(6, Math.round((heightPct / 100) * 40));

          const alerts = bucket.retries + bucket.errors;
          const hasAlerts = alerts > 0;
          const heavyAlert =
            hasAlerts &&
            ((bucket.busyMs < 60_000 && bucket.runs <= 2) ||
              alerts >= Math.max(3, bucket.runs * 0.4));
          const isHovered = hoveredIdx === idx;
          const dimmed = hoveredIdx !== null && !isHovered;

          return (
            <div
              key={bucket.bucketTs}
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx(null)}
              className="group flex h-full flex-1 items-end cursor-default"
            >
              <div
                style={{ height: `${heightPx}px` }}
                className={`relative w-full overflow-hidden rounded-[3px] transition-all duration-150 ${
                  isZero
                    ? 'bg-[#6d7c75]/26 dark:bg-[#8da398]/22'
                    : heavyAlert
                      ? 'bg-[#c49257] dark:bg-[#d6a163]'
                      : 'bg-[#6d7c75]/80 dark:bg-[#8da398]/70'
                } ${dimmed ? 'opacity-45' : isHovered ? 'opacity-100 brightness-110' : ''}`}
              >
                {!isZero && hasAlerts && !heavyAlert && (
                  <span className="absolute inset-x-0 top-0 h-[4px] bg-[#c49257] dark:bg-[#d6a163]" />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* X-Axis Hour Labels */}
      <div className="mt-1 flex items-center justify-between font-mono-code text-[10px] leading-none text-muted tabular-nums">
        {labelIndices.map((idx) => {
          const b = summary.buckets[idx];
          return <span key={idx}>{b ? padHour(b.bucketTs) : '--'}</span>;
        })}
      </div>

      {/* Bottom Summary Row */}
      {backendMissing ? (
        <div
          className="activity-warning mt-2 flex items-center justify-between gap-2 text-[11px] text-[#9e6f35] dark:text-[#e0b276]"
          title={tr('后台 Muho Server 尚未重启加载 /api/ui/activity/24h 接口，请重启 Server（不中断终端）')}
        >
          <span className="truncate">{tr('Server 需重启以加载')}</span>
          <span className="shrink-0 font-mono-code text-[10px] opacity-80">404</span>
        </div>
      ) : (
        <div
          className="mt-2 flex items-center justify-between gap-2 text-[11px] tabular-nums"
          title={tr('活跃时长 {0} · {1} runs · {2} events · {3} retries · {4} errors', formatActiveDuration(summary.totals.busyMs), summary.totals.runs, summary.totals.events, summary.totals.retries, summary.totals.errors)}
        >
          <span className="text-secondary truncate">{leftSummaryLabel}</span>
          <span
            className={`shrink-0 ${
              totalAlerts > 0
                ? 'activity-warning font-medium text-[#b57e3e] dark:text-[#e0b276]'
                : 'text-muted'
            }`}
          >
            {rightSummaryLabel}
          </span>
        </div>
      )}
    </>
  );

  if (compact) {
    return (
      <div
        ref={compactContainerRef}
        data-compact-activity
        data-empty={(maxScore === 0 && totalAlerts === 0) || undefined}
        className="activity-day activity-day-compact relative border-t border-hairline px-3 py-2 select-none"
        onMouseEnter={handleCompactEnter}
        onMouseLeave={handleCompactLeave}
      >
        <button
          type="button"
          aria-expanded={showCompactPopover}
          onClick={() => setCompactPinned((v) => !v)}
          title={compactPinned ? tr('点击收起过去 24 小时详情') : tr('点击展开过去 24 小时详情')}
          className="flex w-full items-center justify-between gap-2 rounded-md py-0.5 text-left transition-colors hover:text-primary cursor-pointer"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono-code text-[10px] font-medium tracking-[0.06em] uppercase text-muted">
              24H
            </span>
            {/* Inline micro sparkline */}
            <span
              aria-hidden="true"
              className="flex h-[12px] w-[56px] shrink-0 items-end gap-[1.5px]"
            >
              {summary.buckets.map((bucket) => {
                const effScore =
                  bucket.score > 0
                    ? bucket.score
                    : bucket.busyMs / 60_000 + bucket.runs * 0.5 + bucket.events * 0.1;
                const isZero = effScore <= 0;
                const h = isZero || maxScore <= 0 ? 2 : Math.max(3, Math.round((effScore / maxScore) * 12));
                const alerts = bucket.retries + bucket.errors;
                return (
                  <span
                    key={bucket.bucketTs}
                    style={{ height: `${h}px` }}
                    className={`flex-1 rounded-[1px] ${
                      isZero
                        ? 'bg-[#6d7c75]/22 dark:bg-[#8da398]/20'
                        : alerts > 0
                          ? 'bg-[#c49257] dark:bg-[#d6a163]'
                          : 'bg-[#6d7c75]/80 dark:bg-[#8da398]/70'
                    }`}
                  />
                );
              })}
            </span>
          </span>

          <span className={`activity-health inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${healthMeta.text}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${healthMeta.dot}`} />
            <span>{healthMeta.label}</span>
          </span>
        </button>

        {showCompactPopover && (
          <div
            className="muho-popover absolute left-2 right-2 bottom-full mb-1.5 z-50 rounded-xl border border-strong bg-surface/96 px-3.5 py-3 shadow-xl backdrop-blur-md"
            onMouseEnter={handleCompactEnter}
            onMouseLeave={handleCompactLeave}
          >
            {hoveredBucket && (
              <div
                role="tooltip"
                className="pointer-events-none absolute left-2 right-2 bottom-full mb-1.5 z-50 rounded-lg border border-strong bg-surface/95 backdrop-blur-md px-2.5 py-2 text-[11px] shadow-lg"
              >
                <div className="flex items-center justify-between gap-2 font-mono-code text-[10.5px] text-primary font-medium">
                  <span>{formatHourRange(hoveredBucket.bucketTs)}</span>
                  <span
                    className={
                      hoveredBucket.retries + hoveredBucket.errors > 0
                        ? 'text-[#b57e3e] dark:text-[#e0b276]'
                        : 'text-muted'
                    }
                  >
                    {hoveredBucket.busyMs > 0
                      ? formatActiveDuration(hoveredBucket.busyMs)
                      : hoveredBucket.score > 0
                        ? tr('活跃')
                        : tr('空闲')}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-secondary tabular-nums">
                  <span>
                    {tr('{0} 次运行', hoveredBucket.runs)} · {tr('{0} 个事件', hoveredBucket.events)}
                  </span>
                  {hoveredBucket.retries + hoveredBucket.errors > 0 && (
                    <span className="font-medium text-[#b57e3e] dark:text-[#e0b276]">
                      {tr('{0} 次重试', hoveredBucket.retries + hoveredBucket.errors)}
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  if (canToggleScope) setScopeMissionOnly((v) => !v);
                }}
                title={
                  canToggleScope
                    ? effectiveMissionId
                      ? tr('当前仅显示 {0}（点击切换为全部）', effectiveMissionId)
                      : tr('点击切换为仅显示当前 Mission')
                    : tr('过去 24 小时工作区活跃度')
                }
                className={`truncate font-mono-code text-[10px] font-medium tracking-[0.06em] uppercase text-muted ${
                  canToggleScope ? 'hover:text-secondary transition-colors cursor-pointer' : 'cursor-default'
                }`}
              >
                {effectiveMissionId ? `${effectiveMissionId} · 24H` : tr('过去 24 小时')}
              </button>

              <span className={`activity-health inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${healthMeta.text}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${healthMeta.dot}`} />
                <span>{healthMeta.label}</span>
              </span>
            </div>

            {renderChartBody()}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-empty={(maxScore === 0 && totalAlerts === 0) || undefined}
      className="activity-day relative border-t border-hairline px-3.5 py-3 select-none"
      onMouseLeave={() => setHoveredIdx(null)}
    >
      {/* Floating hover tooltip */}
      {hoveredBucket && (
        <div
          role="tooltip"
          className="pointer-events-none absolute left-3 right-3 bottom-full mb-1.5 z-40 rounded-lg border border-strong bg-surface/95 backdrop-blur-md px-2.5 py-2 text-[11px] shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 font-mono-code text-[10.5px] text-primary font-medium">
            <span>{formatHourRange(hoveredBucket.bucketTs)}</span>
            <span
              className={
                hoveredBucket.retries + hoveredBucket.errors > 0
                  ? 'text-[#b57e3e] dark:text-[#e0b276]'
                  : 'text-muted'
              }
            >
              {hoveredBucket.busyMs > 0
                ? formatActiveDuration(hoveredBucket.busyMs)
                : hoveredBucket.score > 0
                  ? tr('活跃')
                  : tr('空闲')}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-secondary tabular-nums">
            <span>
              {tr('{0} 次运行', hoveredBucket.runs)} · {tr('{0} 个事件', hoveredBucket.events)}
            </span>
            {hoveredBucket.retries + hoveredBucket.errors > 0 && (
              <span className="font-medium text-[#b57e3e] dark:text-[#e0b276]">
                {tr('{0} 次重试', hoveredBucket.retries + hoveredBucket.errors)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Header Row: LAST 24 HOURS + Health Status */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            if (canToggleScope) setScopeMissionOnly((v) => !v);
          }}
          title={
            canToggleScope
              ? effectiveMissionId
                ? tr('当前仅显示 {0}（点击切换为全部）', effectiveMissionId)
                : tr('点击切换为仅显示当前 Mission')
              : tr('过去 24 小时工作区活跃度')
          }
          className={`truncate font-mono-code text-[10px] font-medium tracking-[0.06em] uppercase text-muted ${
            canToggleScope ? 'hover:text-secondary transition-colors cursor-pointer' : 'cursor-default'
          }`}
        >
          {effectiveMissionId ? `${effectiveMissionId} · 24H` : tr('过去 24 小时')}
        </button>

        <span className={`activity-health inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${healthMeta.text}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${healthMeta.dot}`} />
          <span>{healthMeta.label}</span>
        </span>
      </div>

      {renderChartBody()}
    </div>
  );
};
