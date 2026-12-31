import { tr, getLocale } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  HardDrive,
  Layers,
  MemoryStick,
  Monitor,
  Pencil,
  PlugZap,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Thermometer,
  Trash2,
  WifiOff,
  Zap,
} from 'lucide-react';
import { daemonApi } from '../api/daemonClient';
import {
  HarnessSkillLinkState,
  MachineOverview,
  MachineSkillStatus,
  MachineTelemetry,
} from '../types/muho';

interface DeviceDetailViewProps {
  machine: MachineOverview;
  daemonConnected: boolean;
  syncing: boolean;
  connecting: boolean;
  updatingHc: boolean;
  onBack: () => void;
  onSyncSkills: (options?: { force?: boolean; skill_id?: string }) => Promise<void> | void;
  onConnect: () => Promise<void> | void;
  onConnectionChange: (enabled: boolean) => Promise<void> | void;
  onRename: () => void;
  onUpdateHc: () => Promise<void> | void;
  onDelete: () => void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning') => void;
}

function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(digits)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(digits)} MB`;
  if (bytes < 1024 ** 4) return `${(bytes / 1024 ** 3).toFixed(digits)} GB`;
  return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return tr('{0} 天 {1} 小时', days, hours);
  if (hours > 0) return tr('{0} 小时 {1} 分钟', hours, mins);
  return tr('{0} 分钟', Math.max(1, mins));
}

function barToneClass(percent: number | null | undefined): string {
  if (percent === null || percent === undefined) return 'bg-zinc-400/50';
  if (percent >= 88) return 'bg-rose-500';
  if (percent >= 70) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function skillStatusMeta(status: MachineSkillStatus): { label: string; className: string } {
  switch (status) {
    case 'synced':
      return {
        label: tr('已同步'),
        className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      };
    case 'outdated':
      return {
        label: tr('待更新'),
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    case 'missing':
      return {
        label: tr('未同步'),
        className: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
      };
    case 'conflict':
      return {
        label: tr('保留原目录'),
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    case 'offline':
      return { label: tr('离线'), className: 'bg-subtle text-muted' };
    case 'disabled':
      return { label: tr('已停用'), className: 'bg-subtle text-muted' };
    default:
      return { label: tr('异常'), className: 'bg-rose-500/12 text-rose-700 dark:text-rose-300' };
  }
}

function harnessLinkMeta(h: HarnessSkillLinkState): { label: string; className: string } {
  switch (h.status) {
    case 'synced':
      return { label: tr('已同步'), className: 'text-emerald-700 dark:text-emerald-300' };
    case 'local_unmanaged':
      return { label: tr('保留原目录'), className: 'text-amber-700 dark:text-amber-300' };
    case 'outdated':
      return { label: tr('需更新'), className: 'text-amber-700 dark:text-amber-300' };
    case 'missing':
      return { label: tr('未映射'), className: 'text-muted' };
    default:
      return { label: h.status, className: 'text-rose-600 dark:text-rose-400' };
  }
}

function buildDemoTelemetry(machine: MachineOverview): MachineTelemetry {
  return {
    machine: machine.name,
    collected_at: new Date().toISOString(),
    online: machine.state === 'connected',
    error: machine.state === 'connected' ? null : machine.why ?? 'Offline',
    system: {
      hostname: machine.host ?? `${machine.name}.local`,
      model: machine.platform === 'darwin' ? 'MacBook Pro (Mac17,4)' : 'Cloud GPU Workstation',
      os_name: machine.platform === 'darwin' ? 'macOS 26.0' : 'Ubuntu 24.04 LTS',
      kernel: machine.platform === 'darwin' ? 'Darwin 25.6.0' : 'Linux 6.8.0',
      arch: machine.platform === 'darwin' ? 'arm64' : 'x86_64',
      uptime_seconds: 312_400,
      ip_addresses: ['10.0.0.12'],
      username: 'operator',
    },
    cpu: {
      model: machine.platform === 'darwin' ? 'Apple M5' : 'AMD EPYC 9754 128-Core Processor',
      cores_logical: machine.platform === 'darwin' ? 10 : 64,
      cores_physical: machine.platform === 'darwin' ? 10 : 32,
      usage_percent: 24.6,
      user_percent: 18.2,
      system_percent: 6.4,
      load_avg: [2.14, 1.98, 1.72],
    },
    memory: {
      total_bytes: 32 * 1024 ** 3,
      used_bytes: 19.4 * 1024 ** 3,
      available_bytes: 12.6 * 1024 ** 3,
      usage_percent: 60.6,
      swap_total_bytes: 2 * 1024 ** 3,
      swap_used_bytes: 256 * 1024 ** 2,
    },
    gpus:
      machine.platform === 'darwin'
        ? [
            {
              index: 0,
              name: 'Apple M5',
              vendor: 'apple',
              driver_version: 'Metal 4',
              utilization_percent: null,
              memory_used_bytes: null,
              memory_total_bytes: null,
              temperature_c: null,
              power_draw_w: null,
              power_limit_w: null,
              cores: 10,
              processes: [],
            },
          ]
        : [
            {
              index: 0,
              name: 'NVIDIA H100 80GB HBM3',
              vendor: 'nvidia',
              driver_version: '550.90.07',
              utilization_percent: 72,
              memory_used_bytes: 54 * 1024 ** 3,
              memory_total_bytes: 80 * 1024 ** 3,
              temperature_c: 61,
              power_draw_w: 412,
              power_limit_w: 700,
              cores: null,
              processes: [{ pid: 41022, name: 'python3', memory_bytes: 52 * 1024 ** 3 }],
            },
          ],
    disks: [
      {
        mount: '/',
        filesystem: '/dev/disk3s5',
        total_bytes: 1000 * 1024 ** 3,
        used_bytes: 428 * 1024 ** 3,
        available_bytes: 572 * 1024 ** 3,
        usage_percent: 42.8,
      },
    ],
    processes: [
      {
        pid: 1842,
        user: 'operator',
        cpu_percent: 14.2,
        mem_percent: 3.8,
        rss_bytes: 1.2 * 1024 ** 3,
        state: 'S',
        elapsed: '04:12:09',
        name: 'bun',
        command: 'bun run muho serve --port 3721',
      },
      {
        pid: 2190,
        user: 'operator',
        cpu_percent: 6.5,
        mem_percent: 1.9,
        rss_bytes: 620 * 1024 ** 2,
        state: 'S',
        elapsed: '02:05:11',
        name: 'codex',
        command: 'codex --model gpt-5.4',
      },
    ],
    process_count: 318,
  };
}

export const DeviceDetailView: React.FC<DeviceDetailViewProps> = ({
  machine,
  daemonConnected,
  syncing,
  connecting,
  updatingHc,
  onBack,
  onSyncSkills,
  onConnect,
  onConnectionChange,
  onRename,
  onUpdateHc,
  onDelete,
  onNotify,
}) => {
  const [telemetry, setTelemetry] = useState<MachineTelemetry | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [procSort, setProcSort] = useState<'cpu' | 'mem'>('cpu');
  const [procQuery, setProcQuery] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchTelemetry = useCallback(
    async (refresh = true, silent = false) => {
      if (!daemonConnected) {
        setTelemetry(buildDemoTelemetry(machine));
        return;
      }
      if (machine.state !== 'connected') {
        setTelemetry(null);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const res = await daemonApi.getMachineTelemetry(machine.name, { refresh, limit: 50 });
        if (mountedRef.current) {
          setTelemetry(res.telemetry);
        }
      } catch (err) {
        if (!silent && mountedRef.current) {
          onNotify?.(
            tr('采集设备状态失败'),
            err instanceof Error ? err.message : String(err),
            'warning',
          );
        }
      } finally {
        if (!silent && mountedRef.current) setLoading(false);
      }
    },
    [daemonConnected, machine, onNotify],
  );

  useEffect(() => {
    void fetchTelemetry(false, false);
  }, [fetchTelemetry]);

  useEffect(() => {
    if (!autoRefresh || !daemonConnected || machine.state !== 'connected') return;
    const timer = window.setInterval(() => {
      void fetchTelemetry(true, true);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, daemonConnected, machine.state, fetchTelemetry]);

  const isOnline = machine.state === 'connected';
  const disabled = machine.connection_control === 'disabled';
  const unconfirmed = machine.connection_control === 'unconfirmed';
  const canReconnect = !disabled && !unconfirmed;

  const filteredProcesses = useMemo(() => {
    const list = telemetry?.processes ?? [];
    const q = procQuery.trim().toLowerCase();
    const filtered = q
      ? list.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.command.toLowerCase().includes(q) ||
            p.user.toLowerCase().includes(q) ||
            String(p.pid).includes(q),
        )
      : list;
    return [...filtered].sort((a, b) => {
      if (procSort === 'mem') {
        if (b.rss_bytes !== a.rss_bytes) return b.rss_bytes - a.rss_bytes;
        return b.cpu_percent - a.cpu_percent;
      }
      if (b.cpu_percent !== a.cpu_percent) return b.cpu_percent - a.cpu_percent;
      return b.rss_bytes - a.rss_bytes;
    });
  }, [telemetry?.processes, procQuery, procSort]);

  const handleCopyLoginCmd = async () => {
    const cmd = `hc machine login ${machine.name}`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
      onNotify?.(tr('已复制登录命令'), cmd, 'info');
    } catch {
      onNotify?.(tr('请在终端执行'), cmd, 'info');
    }
  };

  const collectedTimeLabel = telemetry?.collected_at
    ? new Date(telemetry.collected_at).toLocaleTimeString(getLocale(), {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      {/* Top Navigation & Action Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{tr('设备概览')}</span>
          </button>

          <span className="h-4 w-px bg-[var(--border-hairline)]" />

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                isOnline
                  ? 'bg-emerald-500'
                  : machine.state === 'connecting' || machine.state === 'needs_login'
                    ? 'bg-amber-500'
                    : 'bg-zinc-400 dark:bg-zinc-600'
              }`}
            />
            <h1 className="text-[18px] font-semibold text-primary font-mono-code truncate">
              {machine.name}
            </h1>
            {machine.is_hub && (
              <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                {tr('主节点 · Hub')}
              </span>
            )}
            {machine.temporary && (
              <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                {tr('临时沙箱')}
              </span>
            )}
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                isOnline
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : machine.state === 'needs_login'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-subtle text-muted'
              }`}
            >
              {disabled ? tr('已关闭') : unconfirmed ? tr('关闭未确认') : isOnline
                ? tr('在线')
                : machine.state === 'needs_login'
                  ? tr('需登录')
                  : machine.state === 'connecting'
                    ? tr('连接中')
                    : tr('离线')}
            </span>
            {machine.hc_version && (
              <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] text-muted">
                hc {machine.hc_version}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {isOnline && (
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors cursor-pointer ${
                autoRefresh
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
              }`}
              title={tr('每 5 秒自动刷新资源与进程遥测')}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-zinc-400'
                }`}
              />
              <span>{autoRefresh ? tr('实时 5s') : tr('实时刷新')}</span>
            </button>
          )}

          <button
            type="button"
            disabled={loading || !isOnline}
            onClick={() => void fetchTelemetry(true, false)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{tr('刷新')}</span>
          </button>

          {isOnline && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => void onSyncSkills()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{tr('同步 Skill')}</span>
            </button>
          )}

          {!machine.is_hub && (
            <>
              {machine.connection_control && (
                <button
                  type="button"
                  disabled={!daemonConnected || connecting || updatingHc}
                  onClick={() => void onConnectionChange(disabled)}
                  title={disabled ? tr('开启连接') : tr('断开 SSH 和端口转发，保留设备和节点，直到手动开启')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12px] font-medium cursor-pointer disabled:opacity-40 ${
                    disabled ? 'border-transparent bg-accent hover:opacity-90'
                      : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                  }`}
                >
                  <Power className={`h-3.5 w-3.5 ${connecting ? 'animate-pulse' : ''}`} />
                  <span>{disabled ? tr('开启连接') : unconfirmed ? tr('重试关闭') : tr('关闭连接')}</span>
                </button>
              )}
              {!isOnline && canReconnect && (
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => void onConnect()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  <PlugZap className={`h-3.5 w-3.5 ${connecting ? 'animate-pulse' : ''}`} />
                  <span>{connecting ? tr('重连中…') : tr('重新连接')}</span>
                </button>
              )}
              <button
                type="button"
                disabled={!canReconnect || connecting}
                onClick={onRename}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                title={tr('重命名设备')}
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>{tr('重命名')}</span>
              </button>
              {isOnline && (
                <button
                  type="button"
                  disabled={updatingHc}
                  onClick={() => void onUpdateHc()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer disabled:opacity-40"
                  title={tr('将本机 hc 版本同步并重启远端 hc（已有终端不断开）')}
                >
                  <ArrowUpCircle className={`h-3.5 w-3.5 ${updatingHc ? 'animate-spin' : ''}`} />
                  <span>{updatingHc ? tr('更新中…') : tr('更新 hc')}</span>
                </button>
              )}
              <button
                type="button"
                disabled={connecting}
                onClick={onDelete}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                title={tr('移除设备（远端终端继续运行）')}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{tr('删除')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Offline / Needs Login Callout */}
      {!isOnline && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <WifiOff className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-[12.5px] space-y-1">
              <div className="font-medium text-primary">
                {disabled ? tr('已暂停自动连接。重启 Muho 后仍保持关闭，点击「开启连接」可恢复。')
                  : unconfirmed ? tr('尚未确认 SSH 已断开，设备可能仍在连接。请重试关闭。')
                  : machine.state === 'needs_login'
                  ? tr('该设备需要交互式 SSH 登录验证（密码或二次验证）')
                  : tr('当前无法连接到该设备，暂不能采集实时硬件与进程信息')}
              </div>
              {machine.why && <div className="text-secondary">{machine.why}</div>}
            </div>
          </div>
          {machine.state === 'needs_login' && (
            <button
              type="button"
              onClick={() => void handleCopyLoginCmd()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 font-mono-code text-[12px] text-primary hover:bg-elevated cursor-pointer"
            >
              {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5 text-muted" />}
              <span>hc machine login {machine.name}</span>
            </button>
          )}
        </div>
      )}

      {/* Section 1: Device Identity & System Info */}
      <section className="rounded-xl border border-hairline bg-surface p-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-hairline">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
            <Monitor className="h-4 w-4 text-muted" />
            <span>{tr('设备信息')}</span>
          </div>
          {collectedTimeLabel && (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-muted font-mono-code">
              <Clock className="h-3 w-3" />
              {tr('更新于')} {collectedTimeLabel}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-5 gap-y-3.5 pt-3.5 text-[12.5px]">
          <div className="min-w-0">
            <div className="text-[11px] text-muted">{tr('设备型号')}</div>
            <div className="mt-0.5 font-medium text-primary truncate" title={telemetry?.system.model ?? undefined}>
              {telemetry?.system.model ?? (loading ? tr('探测中…') : '—')}
            </div>
          </div>

          <div className="min-w-0">
            <div className="text-[11px] text-muted">{tr('系统 / 架构')}</div>
            <div className="mt-0.5 font-medium text-primary truncate" title={telemetry?.system.kernel ?? undefined}>
              {telemetry?.system.os_name
                ? `${telemetry.system.os_name}${telemetry.system.arch ? ` · ${telemetry.system.arch}` : ''}`
                : machine.platform ?? '—'}
            </div>
            {telemetry?.system.kernel && (
              <div className="text-[11px] font-mono-code text-muted truncate">
                {telemetry.system.kernel}
              </div>
            )}
          </div>

          <div className="min-w-0">
            <div className="text-[11px] text-muted">{tr('主机名 / 地址')}</div>
            <div className="mt-0.5 font-mono-code text-[12px] text-primary truncate">
              {telemetry?.system.hostname ?? machine.host ?? '—'}
            </div>
            <div
              className="text-[11px] font-mono-code text-muted truncate"
              title={machine.target ?? undefined}
            >
              {telemetry?.system.ip_addresses?.length
                ? telemetry.system.ip_addresses.slice(0, 2).join(' · ')
                : machine.target ?? '—'}
            </div>
          </div>

          <div className="min-w-0">
            <div className="text-[11px] text-muted">{tr('运行时间 / 节点')}</div>
            <div className="mt-0.5 font-medium text-primary">
              {formatUptime(telemetry?.system.uptime_seconds)}
              <span className="ml-2 text-[11.5px] font-normal text-muted">
                {tr('· 活跃节点')} {machine.active_node_count}
                {machine.total_node_count > machine.active_node_count
                  ? `/${machine.total_node_count}`
                  : ''}
              </span>
            </div>
            <div className="text-[11px] font-mono-code text-muted truncate">
              {telemetry?.system.username ? `${telemetry.system.username}@` : ''}
              {machine.home_dir ?? (machine.target && !machine.is_hub ? machine.target : '—')}
            </div>
          </div>
        </div>

        {!machine.is_hub && machine.target && (
          <div className="mt-3 pt-2.5 border-t border-hairline flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
            <span className="truncate">
              {tr('连接方式：')}
              <code className="ml-1 font-mono-code text-secondary">
                {machine.via ? `via ${machine.target}` : machine.target}
              </code>
            </span>
            {machine.session && (
              <span>
                hc Session: <code className="font-mono-code text-secondary">{machine.session}</code>
              </span>
            )}
          </div>
        )}
      </section>

      {/* Section 2: CPU, Memory & Disk Cards */}
      {isOnline && (
        <section className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {/* CPU Card */}
          <div className="rounded-xl border border-hairline bg-surface p-4 flex flex-col justify-between gap-3">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-primary">
                  <Cpu className="h-4 w-4 text-muted" />
                  <span>CPU</span>
                </div>
                <span className="text-[20px] font-semibold tabular-nums font-mono-code text-primary">
                  {telemetry?.cpu.usage_percent !== null && telemetry?.cpu.usage_percent !== undefined
                    ? `${telemetry.cpu.usage_percent.toFixed(1)}%`
                    : loading
                      ? '…'
                      : '—'}
                </span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barToneClass(
                    telemetry?.cpu.usage_percent,
                  )}`}
                  style={{
                    width: `${Math.min(100, Math.max(0, telemetry?.cpu.usage_percent ?? 0))}%`,
                  }}
                />
              </div>

              <div
                className="text-[12px] text-secondary truncate"
                title={telemetry?.cpu.model ?? undefined}
              >
                {telemetry?.cpu.model ?? '—'}
              </div>
            </div>

            <div className="space-y-1 pt-2 border-t border-hairline text-[11.5px] text-muted">
              <div className="flex items-center justify-between">
                <span>{tr('核心数')}</span>
                <span className="font-mono-code text-secondary">
                  {telemetry?.cpu.cores_physical &&
                  telemetry.cpu.cores_logical &&
                  telemetry.cpu.cores_physical !== telemetry.cpu.cores_logical
                    ? tr('{0} 核 / {1} 线程', telemetry.cpu.cores_physical, telemetry.cpu.cores_logical)
                    : telemetry?.cpu.cores_logical
                      ? tr('{0} 核', telemetry.cpu.cores_logical)
                      : '—'}
                </span>
              </div>
              {telemetry?.cpu.user_percent !== null && telemetry?.cpu.user_percent !== undefined && (
                <div className="flex items-center justify-between">
                  <span>{tr('用户 / 系统')}</span>
                  <span className="font-mono-code text-secondary">
                    {telemetry.cpu.user_percent.toFixed(1)}% /{' '}
                    {(telemetry.cpu.system_percent ?? 0).toFixed(1)}%
                  </span>
                </div>
              )}
              {telemetry?.cpu.load_avg && (
                <div className="flex items-center justify-between">
                  <span>{tr('负载 (1/5/15m)')}</span>
                  <span className="font-mono-code text-secondary">
                    {telemetry.cpu.load_avg.map((n) => n.toFixed(2)).join(' · ')}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Memory Card */}
          <div className="rounded-xl border border-hairline bg-surface p-4 flex flex-col justify-between gap-3">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-primary">
                  <MemoryStick className="h-4 w-4 text-muted" />
                  <span>{tr('内存')}</span>
                </div>
                <span className="text-[20px] font-semibold tabular-nums font-mono-code text-primary">
                  {telemetry?.memory.usage_percent !== null &&
                  telemetry?.memory.usage_percent !== undefined
                    ? `${telemetry.memory.usage_percent.toFixed(1)}%`
                    : loading
                      ? '…'
                      : '—'}
                </span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barToneClass(
                    telemetry?.memory.usage_percent,
                  )}`}
                  style={{
                    width: `${Math.min(100, Math.max(0, telemetry?.memory.usage_percent ?? 0))}%`,
                  }}
                />
              </div>

              <div className="text-[12px] font-mono-code text-secondary">
                {formatBytes(telemetry?.memory.used_bytes)} / {formatBytes(telemetry?.memory.total_bytes)}
              </div>
            </div>

            <div className="space-y-1 pt-2 border-t border-hairline text-[11.5px] text-muted">
              <div className="flex items-center justify-between">
                <span>{tr('可用内存')}</span>
                <span className="font-mono-code text-secondary">
                  {formatBytes(telemetry?.memory.available_bytes)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>{tr('交换空间 (Swap)')}</span>
                <span className="font-mono-code text-secondary">
                  {telemetry?.memory.swap_total_bytes
                    ? `${formatBytes(telemetry.memory.swap_used_bytes)} / ${formatBytes(
                        telemetry.memory.swap_total_bytes,
                      )}`
                    : tr('未启用')}
                </span>
              </div>
            </div>
          </div>

          {/* Disks Card */}
          <div className="rounded-xl border border-hairline bg-surface p-4 flex flex-col justify-between gap-3">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-primary">
                  <HardDrive className="h-4 w-4 text-muted" />
                  <span>{tr('磁盘存储')}</span>
                </div>
                <span className="text-[11.5px] text-muted font-mono-code">
                  {telemetry?.disks?.length ? tr('{0} 个挂载点', telemetry.disks.length) : '—'}
                </span>
              </div>

              {telemetry?.disks && telemetry.disks.length > 0 ? (
                <div className="space-y-2.5 max-h-36 overflow-y-auto pr-0.5">
                  {telemetry.disks.slice(0, 4).map((disk) => (
                    <div key={disk.mount} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="font-mono-code text-primary truncate" title={disk.filesystem}>
                          {disk.mount}
                        </span>
                        <span className="font-mono-code text-muted shrink-0">
                          {formatBytes(disk.used_bytes, 0)} / {formatBytes(disk.total_bytes, 0)} ·{' '}
                          {(disk.usage_percent ?? 0).toFixed(0)}%
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-elevated">
                        <div
                          className={`h-full rounded-full ${barToneClass(disk.usage_percent ?? 0)}`}
                          style={{ width: `${Math.min(100, Math.max(0, disk.usage_percent ?? 0))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[12px] text-muted py-4 text-center">
                  {loading ? tr('读取磁盘中…') : tr('暂无磁盘信息')}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Section 3: GPU Section */}
      {isOnline && (
        <section className="rounded-xl border border-hairline bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
              <Layers className="h-4 w-4 text-muted" />
              <span>{tr('GPU 显卡')}</span>
              {telemetry?.gpus && telemetry.gpus.length > 0 && (
                <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px] font-normal text-muted">
                  {telemetry.gpus.length} {tr('块')}
                </span>
              )}
            </div>
            {telemetry?.gpus?.[0]?.driver_version && (
              <span className="font-mono-code text-[11.5px] text-muted">
                {telemetry.gpus[0].vendor === 'apple'
                  ? telemetry.gpus[0].driver_version
                  : `Driver ${telemetry.gpus[0].driver_version}`}
              </span>
            )}
          </div>

          {!telemetry ? (
            <div className="text-[12px] text-muted py-2">
              {loading ? tr('正在检测 GPU…') : tr('暂无 GPU 遥测数据')}
            </div>
          ) : (telemetry.gpus ?? []).length === 0 ? (
            <div className="rounded-lg border border-dashed border-hairline px-3.5 py-2.5 text-[12px] text-muted">
              {tr('未检测到独立 GPU（CPU 计算节点或未安装 `nvidia-smi` / `rocm-smi` 驱动）。')}
            </div>
          ) : (
            <div
              className={`grid gap-3 ${
                (telemetry.gpus ?? []).length === 1 ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-2'
              }`}
            >
              {(telemetry.gpus ?? []).map((gpu) => {
                const vramPct =
                  gpu.memory_used_bytes != null &&
                  gpu.memory_total_bytes != null &&
                  gpu.memory_total_bytes > 0
                    ? (gpu.memory_used_bytes / gpu.memory_total_bytes) * 100
                    : null;

                return (
                  <div
                    key={`${gpu.index}-${gpu.name}`}
                    className="rounded-lg border border-hairline bg-canvas/50 p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] font-semibold text-secondary shrink-0">
                          GPU {gpu.index}
                        </span>
                        <span className="text-[13px] font-semibold text-primary truncate">
                          {gpu.name}
                        </span>
                        {gpu.cores && (
                          <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px] text-muted shrink-0">
                            {gpu.cores} {tr('核')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-[11.5px] font-mono-code text-muted shrink-0">
                        {gpu.temperature_c != null && (
                          <span
                            className={`inline-flex items-center gap-1 ${
                              gpu.temperature_c >= 80
                                ? 'text-rose-600 dark:text-rose-400'
                                : gpu.temperature_c >= 68
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-secondary'
                            }`}
                          >
                            <Thermometer className="h-3 w-3" />
                            {gpu.temperature_c}°C
                          </span>
                        )}
                        {gpu.power_draw_w != null && (
                          <span className="inline-flex items-center gap-1 text-secondary">
                            <Zap className="h-3 w-3" />
                            {gpu.power_draw_w.toFixed(0)}W
                            {gpu.power_limit_w != null ? ` / ${gpu.power_limit_w.toFixed(0)}W` : ''}
                          </span>
                        )}
                      </div>
                    </div>

                    {gpu.vendor === 'apple' &&
                    gpu.utilization_percent === null &&
                    vramPct === null ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-secondary">
                        <span>{tr('Apple Silicon 集成 GPU · 共享统一内存（')}{formatBytes(telemetry.memory.total_bytes, 0)}）</span>
                        {gpu.driver_version && (
                          <span className="font-mono-code text-[11.5px] text-muted">
                            {gpu.driver_version}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {/* Utilization */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11.5px]">
                            <span className="text-muted">{tr('算力利用率')}</span>
                            <span className="font-mono-code font-medium text-primary">
                              {gpu.utilization_percent != null
                                ? `${gpu.utilization_percent.toFixed(0)}%`
                                : '—'}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                            <div
                              className={`h-full rounded-full ${barToneClass(
                                gpu.utilization_percent,
                              )}`}
                              style={{
                                width: `${Math.min(100, Math.max(0, gpu.utilization_percent ?? 0))}%`,
                              }}
                            />
                          </div>
                        </div>

                        {/* VRAM */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11.5px]">
                            <span className="text-muted">{tr('显存 (VRAM)')}</span>
                            <span className="font-mono-code font-medium text-primary">
                              {gpu.memory_total_bytes !== null
                                ? `${formatBytes(gpu.memory_used_bytes)} / ${formatBytes(
                                    gpu.memory_total_bytes,
                                  )}`
                                : '—'}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                            <div
                              className={`h-full rounded-full ${barToneClass(vramPct)}`}
                              style={{ width: `${Math.min(100, Math.max(0, vramPct ?? 0))}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {gpu.processes && gpu.processes.length > 0 && (
                      <div className="pt-2 border-t border-hairline space-y-1">
                        <div className="text-[11px] text-muted">{tr('显存占用进程')}</div>
                        <div className="flex flex-wrap gap-1.5">
                          {gpu.processes.map((gp) => (
                            <span
                              key={`${gpu.index}-${gp.pid}`}
                              className="inline-flex items-center gap-1.5 rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-secondary"
                            >
                              <span className="text-primary font-medium">{gp.name}</span>
                              <span className="text-muted">PID {gp.pid}</span>
                              {gp.memory_bytes !== null && (
                                <span className="text-emerald-700 dark:text-emerald-300">
                                  {formatBytes(gp.memory_bytes)}
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Section 4: Running Processes */}
      {isOnline && (
        <section className="rounded-xl border border-hairline bg-surface overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-hairline">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
              <Activity className="h-4 w-4 text-muted" />
              <span>{tr('运行进程')}</span>
              {telemetry?.process_count !== null && telemetry?.process_count !== undefined && (
                <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px] font-normal text-muted font-mono-code">
                  {tr('共')} {telemetry.process_count} {tr('个')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-7.5 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/60 px-2.5">
                <Search className="h-3.5 w-3.5 text-muted" />
                <input
                  value={procQuery}
                  onChange={(e) => setProcQuery(e.target.value)}
                  placeholder={tr('搜索进程 / PID / 用户…')}
                  className="w-40 sm:w-52 bg-transparent text-[12px] text-primary placeholder:text-muted focus:outline-none"
                />
              </div>

              <div className="inline-flex rounded-lg border border-hairline bg-canvas/60 p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => setProcSort('cpu')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                    procSort === 'cpu'
                      ? 'bg-surface text-primary shadow-xs'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  {tr('按 CPU')}
                </button>
                <button
                  type="button"
                  onClick={() => setProcSort('mem')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                    procSort === 'mem'
                      ? 'bg-surface text-primary shadow-xs'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  {tr('按内存')}
                </button>
              </div>
            </div>
          </div>

          <div className="max-h-[360px] overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-surface/95 backdrop-blur-xs border-b border-hairline text-[11px] font-medium text-muted">
                <tr>
                  <th className="py-2 pl-4 pr-2 w-20">PID</th>
                  <th className="py-2 px-2">{tr('进程 / 命令')}</th>
                  <th className="py-2 px-2 w-24">{tr('用户')}</th>
                  <th className="py-2 px-2 w-20 text-right">CPU</th>
                  <th className="py-2 px-2 w-28 text-right">{tr('内存')}</th>
                  <th className="py-2 pl-2 pr-4 w-24 text-right">{tr('运行时长')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] text-[12px]">
                {filteredProcesses.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-muted">
                      {loading ? tr('采集进程列表中…') : tr('没有匹配的进程')}
                    </td>
                  </tr>
                ) : (
                  filteredProcesses.slice(0, 40).map((proc) => (
                    <tr key={proc.pid} className="hover:bg-elevated/40 transition-colors">
                      <td className="py-2 pl-4 pr-2 font-mono-code text-[11.5px] text-muted tabular-nums">
                        {proc.pid}
                      </td>
                      <td className="py-2 px-2 max-w-[340px]">
                        <div className="font-mono-code text-[12px] font-medium text-primary truncate">
                          {proc.name}
                        </div>
                        <div
                          className="font-mono-code text-[11px] text-muted truncate"
                          title={proc.command}
                        >
                          {proc.command}
                        </div>
                      </td>
                      <td className="py-2 px-2 font-mono-code text-[11.5px] text-secondary truncate max-w-[96px]">
                        {proc.user}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-mono-code tabular-nums ${
                          (proc.cpu_percent ?? 0) >= 50
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : (proc.cpu_percent ?? 0) >= 15
                              ? 'text-amber-600 dark:text-amber-400 font-medium'
                              : 'text-secondary'
                        }`}
                      >
                        {(proc.cpu_percent ?? 0).toFixed(1)}%
                      </td>
                      <td className="py-2 px-2 text-right font-mono-code tabular-nums text-secondary whitespace-nowrap">
                        <span>{formatBytes(proc.rss_bytes ?? 0)}</span>
                        <span className="ml-1 text-[10.5px] text-muted">
                          ({(proc.mem_percent ?? 0).toFixed(1)}%)
                        </span>
                      </td>
                      <td className="py-2 pl-2 pr-4 text-right font-mono-code text-[11.5px] text-muted tabular-nums whitespace-nowrap">
                        {proc.elapsed ?? '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Section 5: Installed Harnesses & Skill Sync Details */}
      <section className="rounded-xl border border-hairline bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-hairline">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
            <Terminal className="h-4 w-4 text-muted" />
            <span>{tr('Harness 与 Skill 同步状态')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
            {machine.installed_harnesses.length > 0 ? (
              machine.installed_harnesses.map((h) => (
                <span
                  key={h}
                  className="rounded-md bg-elevated px-2 py-0.5 font-mono-code text-[11.5px] text-secondary"
                >
                  {h}
                </span>
              ))
            ) : (
              <span className="text-muted text-[12px]">{tr('默认 ~/.agents/skills')}</span>
            )}
          </div>
        </div>

        {machine.skill_states.length === 0 ? (
          <div className="text-[12.5px] text-muted">{tr('暂无全局 Skill 记录。')}</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {machine.skill_states.map((st) => {
              const sm = skillStatusMeta(st.status);
              return (
                <div
                  key={st.skill_id}
                  className="rounded-lg border border-hairline bg-canvas/40 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-code text-[12.5px] font-semibold text-primary">
                      {st.skill_id}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${sm.className}`}>
                        {sm.label}
                      </span>
                      {st.status === 'conflict' && isOnline && (
                        <button
                          type="button"
                          onClick={() => void onSyncSkills({ skill_id: st.skill_id, force: true })}
                          className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                        >
                          {tr('覆盖接管')}
                        </button>
                      )}
                    </div>
                  </div>
                  {st.harnesses.length > 0 && (
                    <div className="space-y-1 border-t border-hairline pt-2">
                      {st.harnesses.map((h) => {
                        const hl = harnessLinkMeta(h);
                        return (
                          <div
                            key={`${st.skill_id}-${h.harness}`}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="font-mono-code text-muted truncate">
                              {h.harness}: {h.target_path}
                            </span>
                            <span className={`shrink-0 inline-flex items-center gap-1 ${hl.className}`}>
                              {h.status === 'synced' && <CheckCircle2 className="h-3 w-3" />}
                              {hl.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-center gap-2 text-[11.5px] text-muted pt-1">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>{tr('主节点单向差量同步；未纳管的本机真实目录默认跳过保护，绝不静默覆写。')}</span>
        </div>
      </section>
    </div>
  );
};
