import { tr, getLocale } from '../i18n';
import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Laptop,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  daemonApi,
  HarnessInstallMethod,
  HarnessUpdateCheckResult,
  HarnessUpdateEntry,
  HcUpdateCheckResult,
  MuhoUpdateStatus,
  ServerClientTokenItem,
  StaleHarnessNodeRef,
  SystemInfoResult,
} from '../api/daemonClient';
import type { HarnessClient } from '../types/muho';
import { NodeAppIcon } from './NodeAppIcon';
import {
  invokeLocalClipboardWrite,
  isRemoteServerContext,
  isTauriDesktop,
} from '../utils/desktopBridge';

type SystemTabId = 'updates' | 'remote' | 'runtime';

export interface SystemSettingsPanelProps {
  daemonConnected: boolean;
  systemInfo: SystemInfoResult | null;
  loadingSystemInfo: boolean;
  onRefreshSystemInfo: () => Promise<void> | void;
  restartingDaemon?: boolean;
  onRestartDaemon?: () => Promise<void> | void;
  onNotify?: (title: string, description?: string, tone?: 'info' | 'success' | 'warning') => void;
}

function formatUptime(sec: number): string {
  if (sec < 60) return tr('{0} 秒', sec);
  const mins = Math.floor(sec / 60);
  if (mins < 60) return tr('{0} 分钟', mins);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return tr('{0} 小时 {1} 分钟', hours, remMins);
  const days = Math.floor(hours / 24);
  return tr('{0} 天 {1} 小时', days, hours % 24);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatInstallMethodLabel(method: HarnessInstallMethod): string {
  switch (method) {
    case 'npm':
      return 'npm';
    case 'pnpm':
      return 'pnpm';
    case 'bun':
      return 'Bun';
    case 'homebrew':
      return 'Homebrew';
    case 'uv':
      return 'uv';
    case 'native':
      return tr('原生安装');
    default:
      return 'CLI';
  }
}

function formatRuntimeModeLabel(mode: SystemInfoResult['runtimeMode']): string {
  switch (mode) {
    case 'desktop_sidecar':
      return tr('桌面端');
    case 'standalone_binary':
      return tr('独立运行');
    case 'supervised':
      return tr('系统服务');
    case 'dev_source':
      return tr('源码开发');
  }
}

function formatMachineState(state: 'connecting' | 'connected' | 'needs_login' | 'unreachable'): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (state) {
    case 'connected':
      return {
        label: tr('在线'),
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-600 dark:text-emerald-400',
      };
    case 'connecting':
      return {
        label: tr('连接中'),
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-600 dark:text-amber-400',
      };
    case 'needs_login':
      return {
        label: tr('需登录'),
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-600 dark:text-amber-400',
      };
    case 'unreachable':
      return {
        label: tr('离线'),
        dotClass: 'bg-zinc-400 dark:bg-zinc-600',
        textClass: 'text-muted',
      };
  }
}

async function copyTextSafely(text: string): Promise<boolean> {
  if (isTauriDesktop()) {
    const ok = await invokeLocalClipboardWrite(text);
    if (ok) return true;
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const SystemSettingsPanel: React.FC<SystemSettingsPanelProps> = ({
  daemonConnected,
  systemInfo,
  loadingSystemInfo,
  onRefreshSystemInfo,
  restartingDaemon = false,
  onRestartDaemon,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<SystemTabId>('updates');

  // hc-core runtime & update state
  const [hcCheck, setHcCheck] = useState<HcUpdateCheckResult | null>(null);
  const [checkingHc, setCheckingHc] = useState(false);
  const [updatingHc, setUpdatingHc] = useState(false);
  const [restartingHc, setRestartingHc] = useState(false);
  const [updatingRemoteHc, setUpdatingRemoteHc] = useState<string | null>(null);

  // Muho GitHub Releases update state
  const [muhoUpdate, setMuhoUpdate] = useState<MuhoUpdateStatus | null>(null);
  const [checkingMuhoUpdate, setCheckingMuhoUpdate] = useState(false);
  const [deferredRestart, setDeferredRestart] = useState(false);
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);

  // Local Agent Harness CLI update state
  const [harnessCheck, setHarnessCheck] = useState<HarnessUpdateCheckResult | null>(null);
  const [checkingHarnesses, setCheckingHarnesses] = useState(false);
  const [updatingHarnesses, setUpdatingHarnesses] = useState<Record<string, boolean>>({});
  const [refreshingHarnessTarget, setRefreshingHarnessTarget] = useState<string | null>(null);
  const [expandedHarnessOutput, setExpandedHarnessOutput] = useState<Record<string, boolean>>({});
  const [showUninstalledHarnesses, setShowUninstalledHarnesses] = useState(false);

  // Remote pairing & revocable client tokens state
  const [serverTokens, setServerTokens] = useState<ServerClientTokenItem[]>([]);
  const [pairingUri, setPairingUri] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [showRevokedHistory, setShowRevokedHistory] = useState(false);

  // Copy feedback key
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string, fallbackHint?: string) => {
    const ok = await copyTextSafely(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1600);
    } else {
      onNotify?.(tr('复制失败'), fallbackHint ?? tr('请手动选中内容复制'), 'warning');
    }
  };

  const loadServerTokens = async () => {
    if (!daemonConnected) return;
    try {
      const res = await daemonApi.listServerTokens();
      setServerTokens(res.tokens ?? []);
    } catch {
      // Ignore on older servers without /api/ui/server/tokens
    }
  };

  const loadHcUpdateCheck = async (force = false) => {
    if (!daemonConnected) return;
    setCheckingHc(true);
    try {
      const res = await daemonApi.checkHcUpdates(force);
      setHcCheck(res);
    } catch (err) {
      if (force) {
        onNotify?.(
          tr('检查 hc-core 更新失败'),
          err instanceof Error ? err.message : String(err),
          'warning',
        );
      }
    } finally {
      setCheckingHc(false);
    }
  };

  const loadMuhoUpdateStatus = async () => {
    if (!daemonConnected) return;
    try {
      const status = await daemonApi.getMuhoUpdateStatus();
      setMuhoUpdate(status);
    } catch {
      // Ignore transient errors
    }
  };

  const loadHarnessUpdateCheck = async (force = false) => {
    if (!daemonConnected) return;
    setCheckingHarnesses(true);
    try {
      const res = await daemonApi.checkHarnessUpdates(force);
      setHarnessCheck(res);
    } catch (err) {
      if (force) {
        onNotify?.(
          tr('检测本地 Harness 失败'),
          err instanceof Error ? err.message : String(err),
          'warning',
        );
      }
    } finally {
      setCheckingHarnesses(false);
    }
  };

  const handleRefreshAll = async () => {
    if (!daemonConnected) return;
    await Promise.all([
      Promise.resolve(onRefreshSystemInfo()),
      loadServerTokens(),
      loadHcUpdateCheck(false),
      loadMuhoUpdateStatus(),
      loadHarnessUpdateCheck(false),
    ]);
  };

  useEffect(() => {
    if (!daemonConnected) return;
    void onRefreshSystemInfo();
    void loadServerTokens();
    void loadHcUpdateCheck(false);
    void loadMuhoUpdateStatus();
    void loadHarnessUpdateCheck(false);
  }, [daemonConnected]);

  // Poll Muho update progress while active
  useEffect(() => {
    if (!daemonConnected || !muhoUpdate) return;
    const activePhases = new Set(['downloading', 'verifying', 'installing']);
    if (!activePhases.has(muhoUpdate.phase)) return;
    const timer = window.setInterval(() => {
      void daemonApi
        .getMuhoUpdateStatus()
        .then((next) => setMuhoUpdate(next))
        .catch(() => {});
    }, 450);
    return () => window.clearInterval(timer);
  }, [daemonConnected, muhoUpdate?.phase]);

  const handleCheckAllUpdates = async () => {
    if (!daemonConnected || checkingMuhoUpdate || checkingHc || checkingHarnesses) return;
    setCheckingMuhoUpdate(true);
    setCheckingHc(true);
    setCheckingHarnesses(true);
    try {
      const [muhoRes, hcRes, harnessRes] = await Promise.all([
        daemonApi.checkMuhoUpdate(true).catch((err) => {
          onNotify?.(
            tr('检查 Muho 更新失败'),
            err instanceof Error ? err.message : String(err),
            'warning',
          );
          return null;
        }),
        daemonApi.checkHcUpdates(true).catch((err) => {
          onNotify?.(
            tr('检查 hc-core 更新失败'),
            err instanceof Error ? err.message : String(err),
            'warning',
          );
          return null;
        }),
        daemonApi.checkHarnessUpdates(true).catch((err) => {
          onNotify?.(
            tr('检查本地 Harness 更新失败'),
            err instanceof Error ? err.message : String(err),
            'warning',
          );
          return null;
        }),
      ]);
      if (muhoRes) setMuhoUpdate(muhoRes);
      if (hcRes) setHcCheck(hcRes);
      if (harnessRes) setHarnessCheck(harnessRes);

      if (muhoRes?.error) {
        onNotify?.(tr('检查 Muho 更新失败'), muhoRes.error, 'warning');
      } else {
        const updates: string[] = [];
        if (muhoRes?.updateAvailable && muhoRes.latestVersion) {
          updates.push(`Muho v${muhoRes.latestVersion}`);
        }
        if (hcRes?.updateAvailable && hcRes.latestVersion) {
          updates.push(`hc-core ${hcRes.latestVersion}`);
        }
        for (const h of harnessRes?.harnesses ?? []) {
          if (h.updateAvailable && h.latestVersion) {
            updates.push(`${h.displayName} v${h.latestVersion}`);
          }
        }
        if (updates.length > 0) {
          onNotify?.(tr('发现可用更新'), updates.join(' · '), 'info');
        } else if (muhoRes || hcRes || harnessRes) {
          onNotify?.(
            tr('当前已是最新版本'),
            muhoRes ? `Muho v${muhoRes.currentVersion}` : undefined,
            'success',
          );
        }
      }
    } finally {
      setCheckingMuhoUpdate(false);
      setCheckingHc(false);
      setCheckingHarnesses(false);
    }
  };

  const handleUpdateHarness = async (entry: HarnessUpdateEntry) => {
    if (!daemonConnected || updatingHarnesses[entry.client]) return;
    setUpdatingHarnesses((prev) => ({ ...prev, [entry.client]: true }));
    try {
      const res = await daemonApi.updateLocalHarness(entry.client);
      await loadHarnessUpdateCheck(false);
      if (res.updated) {
        const staleCount = res.entry?.staleNodes?.length ?? 0;
        onNotify?.(
          tr('{0} 已更新', entry.displayName),
          `${res.previousVersion ? `v${res.previousVersion}` : tr('旧版')} → ${
            res.currentVersion ? `v${res.currentVersion}` : tr('最新版')
          }${staleCount > 0 ? tr(' · {0} 个运行中节点可刷新会话', staleCount) : ''}`,
          'success',
        );
      } else if (res.ok) {
        onNotify?.(
          tr('{0} 已是最新', entry.displayName),
          res.currentVersion ? tr('当前版本 v{0}', res.currentVersion) : undefined,
          'success',
        );
      }
    } catch (err) {
      setExpandedHarnessOutput((prev) => ({ ...prev, [entry.client]: true }));
      await loadHarnessUpdateCheck(false);
      onNotify?.(
        tr('更新 {0} 失败', entry.displayName),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setUpdatingHarnesses((prev) => ({ ...prev, [entry.client]: false }));
    }
  };

  const handleRefreshStaleNodes = async (
    client: HarnessClient,
    displayName: string,
    targetNode?: StaleHarnessNodeRef,
  ) => {
    if (!daemonConnected || refreshingHarnessTarget) return;
    const key = targetNode
      ? `${client}:${targetNode.kind}:${targetNode.missionId ?? ''}:${targetNode.nodeId}`
      : `${client}:all`;
    setRefreshingHarnessTarget(key);
    try {
      const res = await daemonApi.refreshStaleHarnessNodes(
        client,
        targetNode
          ? {
              includeWorking: true,
              nodes: [
                {
                  kind: targetNode.kind,
                  missionId: targetNode.missionId,
                  nodeId: targetNode.nodeId,
                },
              ],
            }
          : { includeWorking: false },
      );
      await loadHarnessUpdateCheck(false);
      if (res.failed > 0) {
        onNotify?.(
          tr('{0} 部分节点刷新失败', displayName),
          tr('成功 {0} 个，失败 {1} 个', res.refreshed, res.failed),
          'warning',
        );
      } else if (res.refreshed > 0) {
        onNotify?.(
          tr('已刷新 {0} 个 {1} 会话', res.refreshed, displayName),
          res.skippedWorkingCount > 0
            ? tr('已自动跳过 {0} 个正在执行中的节点', res.skippedWorkingCount)
            : tr('终端已重启并恢复原会话上下文'),
          'success',
        );
      } else if (res.skippedWorkingCount > 0) {
        onNotify?.(
          tr('当前旧版节点均在执行中'),
          tr('已跳过 {0} 个工作中节点，可待其空闲后刷新或单独点击刷新', res.skippedWorkingCount),
          'info',
        );
      }
    } catch (err) {
      onNotify?.(
        tr('刷新 {0} 节点会话失败', displayName),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setRefreshingHarnessTarget(null);
    }
  };

  const handleStartMuhoUpdate = async () => {
    if (!daemonConnected) return;
    setDeferredRestart(false);
    try {
      const next = await daemonApi.applyMuhoUpdate(muhoUpdate?.latestVersion ?? undefined);
      setMuhoUpdate(next);
    } catch (err) {
      onNotify?.(
        tr('启动 Muho 更新失败'),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    }
  };

  const handleRelaunchAfterUpdate = async () => {
    // ADR-0010 P1-1: Never relaunch local Desktop app when managing a remote Muho Server!
    if (muhoUpdate?.runtimeMode === 'desktop_sidecar' && !isRemoteServerContext()) {
      const tauriInvoke = (
        window as Window & {
          __TAURI_INTERNALS__?: {
            invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__?.invoke;
      if (tauriInvoke) {
        try {
          await tauriInvoke('relaunch_desktop_app');
          return;
        } catch (err) {
          onNotify?.(
            tr('重启桌面端失败'),
            err instanceof Error ? err.message : String(err),
            'warning',
          );
          return;
        }
      }
    }
    if (onRestartDaemon) {
      await onRestartDaemon();
      await onRefreshSystemInfo();
      await loadMuhoUpdateStatus();
    }
  };

  const handleUpdateHcLocal = async (syncRemotes = false) => {
    if (!daemonConnected || updatingHc) return;
    setUpdatingHc(true);
    try {
      const res = await daemonApi.updateHcLocal({ syncRemotes });
      await loadHcUpdateCheck(true);
      const syncedCount = res.remoteResults.filter((r) => r.ok).length;
      onNotify?.(
        tr('hc-core 更新完成'),
        tr('{0} → {1}{2}（运行中的终端未中断）', res.previousVersion ?? '?', res.currentVersion ?? '?', syncedCount > 0 ? tr(' · 已同步 {0} 台远端机器', syncedCount) : ''),
        'success',
      );
    } catch (err) {
      onNotify?.(
        tr('更新 hc-core 失败'),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setUpdatingHc(false);
    }
  };

  const handleRestartHcLocal = async () => {
    if (!daemonConnected || restartingHc) return;
    setRestartingHc(true);
    try {
      const res = await daemonApi.restartHcLocal();
      await loadHcUpdateCheck(false);
      onNotify?.(
        tr('hc-core 已重启'),
        tr('当前版本 {0}（运行中的终端已保留）', res.version ?? 'online'),
        'success',
      );
    } catch (err) {
      onNotify?.(
        tr('重启 hc-core 失败'),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setRestartingHc(false);
    }
  };

  const handleSyncRemoteHc = async (machineName: string) => {
    if (!daemonConnected || updatingRemoteHc) return;
    setUpdatingRemoteHc(machineName);
    try {
      await daemonApi.updateMachineHc(machineName);
      await loadHcUpdateCheck(true);
      onNotify?.(tr('远端 hc-core 已同步更新'), machineName, 'success');
    } catch (err) {
      onNotify?.(
        tr('同步远端 {0} hc-core 失败', machineName),
        err instanceof Error ? err.message : String(err),
        'warning',
      );
    } finally {
      setUpdatingRemoteHc(null);
    }
  };

  const handleGeneratePairing = async () => {
    if (!daemonConnected || pairingLoading) return;
    setPairingLoading(true);
    try {
      const res = await daemonApi.createServerPairing();
      setPairingUri(res.pairing_uri);
      onNotify?.(tr('一次性配对串已生成'), tr('有效期 5 分钟，最多允许 3 次错误尝试。'), 'success');
    } catch (err) {
      onNotify?.(tr('生成配对串失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleRevokeServerToken = async (tokenId: string) => {
    if (revokingId) return;
    setRevokingId(tokenId);
    try {
      await daemonApi.revokeServerToken(tokenId);
      setConfirmRevokeId(null);
      await loadServerTokens();
      onNotify?.(tr('已吊销客户端令牌'), tr('令牌 {0} 已失效，活跃连接已立即断开。', tokenId), 'info');
    } catch (err) {
      onNotify?.(tr('吊销失败'), err instanceof Error ? err.message : String(err), 'warning');
    } finally {
      setRevokingId(null);
    }
  };

  // Derived states for calm, clear presentation
  const isMuhoBusy =
    muhoUpdate?.phase === 'downloading' ||
    muhoUpdate?.phase === 'verifying' ||
    muhoUpdate?.phase === 'installing';
  const isMuhoReadyToRestart = muhoUpdate?.phase === 'ready_to_restart';
  const canDownloadMuho = Boolean(
    muhoUpdate?.updateAvailable &&
      muhoUpdate.canSelfUpdate &&
      muhoUpdate.release?.asset &&
      !isMuhoBusy &&
      !isMuhoReadyToRestart,
  );
  const canRestartAfterUpdate = Boolean(
    muhoUpdate?.runtimeMode === 'desktop_sidecar' || onRestartDaemon,
  );
  const restartUpdateLabel = restartingDaemon
    ? tr('正在重启…')
    : isRemoteServerContext()
      ? tr('立即重启远端 Server')
      : muhoUpdate?.runtimeMode === 'desktop_sidecar'
        ? tr('立即重启 Muho')
        : tr('立即重启');

  const outdatedRemoteMachines = (hcCheck?.remoteMachines ?? []).filter(
    (m) => m.state === 'connected' && m.outdated,
  );
  const harnessList = harnessCheck?.harnesses ?? [];
  const installedHarnesses = [...harnessList.filter((h) => h.installed)].sort((a, b) => {
    if (a.updateAvailable !== b.updateAvailable) return a.updateAvailable ? -1 : 1;
    const aStale = (a.staleNodes ?? []).length;
    const bStale = (b.staleNodes ?? []).length;
    if (aStale !== bStale) return bStale - aStale;
    if (a.runningNodeCount !== b.runningNodeCount) return b.runningNodeCount - a.runningNodeCount;
    return 0;
  });
  const uninstalledHarnesses = harnessList.filter((h) => !h.installed);
  const harnessUpdateCount = harnessCheck?.updateAvailableCount ?? 0;
  const totalStaleHarnessNodes = harnessCheck?.staleNodeCount ?? 0;
  const pendingUpdateCount =
    (muhoUpdate?.updateAvailable || isMuhoReadyToRestart ? 1 : 0) +
    (hcCheck?.updateAvailable ? 1 : 0) +
    (outdatedRemoteMachines.length > 0 ? 1 : 0) +
    harnessUpdateCount;

  const activeTokens = serverTokens.filter((t) => t.active);
  const revokedTokens = serverTokens.filter((t) => !t.active);

  const checkingAny = checkingMuhoUpdate || checkingHc || checkingHarnesses;
  const displayVersion = systemInfo?.version ?? muhoUpdate?.currentVersion ?? null;
  const sshQuickCmd = `muho server add ${systemInfo?.serverDisplayName || 'my-server'} --ssh-host <ssh-host>`;

  const heroStatusText = (() => {
    if (!daemonConnected) {
      return tr('当前处于离线预览模式，连接 Muho Server 后可管理更新、服务与远程配对。');
    }
    if (isMuhoReadyToRestart) {
      return tr('新版本 v{0} 已安装就位，重启后即可生效（运行中的终端不受影响）。', muhoUpdate?.installedVersion ?? muhoUpdate?.latestVersion ?? '');
    }
    if (isMuhoBusy) {
      return muhoUpdate?.message ?? tr('正在后台准备 Muho 新版本…');
    }
    if (pendingUpdateCount > 0 || totalStaleHarnessNodes > 0) {
      const items: string[] = [];
      if (muhoUpdate?.updateAvailable && muhoUpdate.latestVersion) {
        items.push(`Muho v${muhoUpdate.latestVersion}`);
      }
      if (hcCheck?.updateAvailable && hcCheck.latestVersion) {
        items.push(`hc-core ${hcCheck.latestVersion}`);
      }
      if (harnessUpdateCount > 0) {
        items.push(tr('{0} 个本地 Harness 可更新', harnessUpdateCount));
      }
      if (totalStaleHarnessNodes > 0) {
        items.push(tr('{0} 个旧版节点待刷新', totalStaleHarnessNodes));
      }
      if (outdatedRemoteMachines.length > 0) {
        items.push(tr('{0} 台远端引擎待同步', outdatedRemoteMachines.length));
      }
      return tr('有可用更新或待刷新项：{0}', items.join(' · '));
    }
    if (!systemInfo) {
      return tr('正在获取本机服务与版本状态…');
    }
    const parts = [tr('后台服务运行正常'), tr('已运行 {0}', formatUptime(systemInfo.uptimeSec))];
    if (hcCheck) {
      parts.push(tr('{0} 个活跃终端', hcCheck.liveTerminals));
    }
    return parts.join(' · ');
  })();

  return (
    <div className="space-y-5">
      {/* Page Title */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-primary">{tr('系统与更新')}</h1>
          <p className="mt-1 text-[13px] text-secondary">
            {tr('统一管理软件与终端引擎更新、多设备远程配对以及后台服务状态。')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleRefreshAll()}
          disabled={!daemonConnected || loadingSystemInfo || checkingAny}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loadingSystemInfo || checkingAny ? 'animate-spin' : ''}`}
          />
          <span>{tr('刷新')}</span>
        </button>
      </div>

      {/* Unified Overview Hero Card */}
      <div className="rounded-2xl border border-hairline bg-rail/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-hairline bg-surface">
              <Server className="h-5 w-5 text-primary" />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[var(--bg-rail)] ${
                  !daemonConnected
                    ? 'bg-zinc-400'
                    : isMuhoReadyToRestart
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                }`}
              />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15.5px] font-semibold text-primary">
                  Muho{displayVersion ? ` v${displayVersion}` : ''}
                </span>
                {systemInfo && (
                  <span className="rounded-md border border-hairline bg-elevated px-2 py-0.5 text-[11px] font-medium text-secondary">
                    {formatRuntimeModeLabel(systemInfo.runtimeMode)}
                  </span>
                )}
                {systemInfo?.headless && (
                  <span className="rounded-md bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-400">
                    Headless
                  </span>
                )}
                {daemonConnected &&
                  !isMuhoReadyToRestart &&
                  !isMuhoBusy &&
                  pendingUpdateCount === 0 &&
                  muhoUpdate?.latestVersion && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <Check className="h-3 w-3" />
                      <span>{tr('已是最新')}</span>
                    </span>
                  )}
              </div>
              <p
                className={`mt-1 text-[12.5px] ${
                  isMuhoReadyToRestart
                    ? 'text-amber-700 dark:text-amber-300'
                    : pendingUpdateCount > 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-secondary'
                }`}
              >
                {heroStatusText}
              </p>
            </div>
          </div>

          {/* Single contextual CTA — never duplicates actions already expanded below */}
          {daemonConnected && (
            <div className="flex items-center gap-2 shrink-0">
              {isMuhoReadyToRestart && deferredRestart && canRestartAfterUpdate ? (
                <button
                  type="button"
                  disabled={restartingDaemon}
                  onClick={() => void handleRelaunchAfterUpdate()}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  <RotateCcw className={`h-3.5 w-3.5 ${restartingDaemon ? 'animate-spin' : ''}`} />
                  <span>{restartUpdateLabel}</span>
                </button>
              ) : !isMuhoReadyToRestart && pendingUpdateCount > 0 && activeTab !== 'updates' ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('updates')}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{tr('查看更新 (')}{pendingUpdateCount})</span>
                </button>
              ) : !isMuhoReadyToRestart ? (
                <button
                  type="button"
                  disabled={checkingAny || isMuhoBusy}
                  onClick={() => void handleCheckAllUpdates()}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-hairline bg-canvas px-3.5 text-[12.5px] font-medium text-primary hover:bg-elevated disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checkingAny ? 'animate-spin' : ''}`} />
                  <span>{checkingAny ? tr('正在检查…') : tr('检查更新')}</span>
                </button>
              ) : null}
            </div>
          )}
        </div>

        {/* Contextual update progress / restart prompt drawer (always visible across tabs) */}
        {daemonConnected &&
          muhoUpdate &&
          (isMuhoBusy || (isMuhoReadyToRestart && !deferredRestart)) && (
            <div className="mt-4 rounded-xl border border-hairline bg-canvas/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3 text-[12.5px]">
                <span className="font-medium text-primary">
                  {muhoUpdate.message ??
                    (muhoUpdate.phase === 'downloading'
                      ? tr('正在下载更新包…')
                      : muhoUpdate.phase === 'verifying'
                        ? tr('正在校验 SHA-256…')
                        : muhoUpdate.phase === 'installing'
                          ? tr('正在安装更新…')
                          : tr('更新已就绪'))}
                </span>
                <span className="font-mono-code text-[12px] text-secondary shrink-0">
                  {muhoUpdate.progressPercent}%
                  {muhoUpdate.totalBytes > 0 && muhoUpdate.phase === 'downloading'
                    ? ` · ${formatBytes(muhoUpdate.bytesDownloaded)} / ${formatBytes(muhoUpdate.totalBytes)}`
                    : ''}
                </span>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                <div
                  className={`h-full transition-all duration-300 ${
                    isMuhoReadyToRestart ? 'bg-emerald-500' : 'bg-[var(--accent)]'
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(0, muhoUpdate.progressPercent))}%`,
                  }}
                />
              </div>

              {isMuhoReadyToRestart && !deferredRestart && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[12px] text-secondary">
                    v{muhoUpdate.installedVersion} {tr('已校验就位，重启期间运行中的终端保持存活。')}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDeferredRestart(true)}
                      className="h-7.5 rounded-lg border border-hairline bg-surface px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                    >
                      {tr('稍后重启')}
                    </button>
                    {canRestartAfterUpdate && (
                      <button
                        type="button"
                        disabled={restartingDaemon}
                        onClick={() => void handleRelaunchAfterUpdate()}
                        className="inline-flex h-7.5 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw
                          className={`h-3 w-3 ${restartingDaemon ? 'animate-spin' : ''}`}
                        />
                        <span>{restartUpdateLabel}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
      </div>

      {/* Segmented Sub-navigation */}
      <div
        role="tablist"
        aria-label={tr('系统与更新分区')}
        className="inline-flex items-center gap-1 rounded-xl bg-rail p-1"
      >
        {(
          [
            {
              id: 'updates' as const,
              label: tr('软件更新'),
              icon: <Download className="h-3.5 w-3.5" />,
              badge:
                pendingUpdateCount > 0 ? (
                  <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-500/18 px-1.5 font-mono-code text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                    {pendingUpdateCount}
                  </span>
                ) : null,
            },
            {
              id: 'remote' as const,
              label: tr('远程访问'),
              icon: <KeyRound className="h-3.5 w-3.5" />,
              badge:
                activeTokens.length > 0 ? (
                  <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-elevated px-1.5 font-mono-code text-[10.5px] text-secondary">
                    {activeTokens.length}
                  </span>
                ) : null,
            },
            {
              id: 'runtime' as const,
              label: tr('服务与诊断'),
              icon: <Activity className="h-3.5 w-3.5" />,
              badge: null,
            },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] transition-all cursor-pointer ${
                active
                  ? 'bg-surface text-primary font-medium shadow-xs border border-hairline'
                  : 'text-secondary hover:text-primary border border-transparent'
              }`}
            >
              <span className={active ? 'text-primary' : 'text-muted'}>{tab.icon}</span>
              <span>{tab.label}</span>
              {tab.badge}
            </button>
          );
        })}
      </div>

      {/* TAB 1: SOFTWARE & ENGINE UPDATES */}
      {activeTab === 'updates' && (
        <div className="space-y-4">
          {!daemonConnected ? (
            <div className="rounded-xl border border-hairline bg-surface p-5 text-[13px] text-muted">
              {tr('连接 Muho Server 后可检查并更新 Muho 与 hc-core 终端引擎。')}
            </div>
          ) : (
            <>
              {/* Component Versions List */}
              <div className="rounded-xl border border-hairline bg-surface divide-y divide-hairline overflow-hidden">
                {/* Row 1: Muho Application */}
                <div className="p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary">
                        <Sparkles className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-primary">{tr('Muho 应用')}</span>
                          {displayVersion && (
                            <span className="font-mono-code text-[12px] text-secondary">
                              v{displayVersion}
                            </span>
                          )}
                          {isMuhoReadyToRestart ? (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                              v{muhoUpdate?.installedVersion} {tr('待重启')}
                            </span>
                          ) : muhoUpdate?.updateAvailable && muhoUpdate.latestVersion ? (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                              {tr('新版本 v')}{muhoUpdate.latestVersion}
                            </span>
                          ) : muhoUpdate?.latestVersion ? (
                            <span className="text-[11.5px] text-muted">{tr('已是最新')}</span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted">
                          {muhoUpdate?.runtimeMode === 'dev_source' ? (
                            <>
                              {tr('源码开发模式（仅提醒），请通过')}{' '}
                              <code className="font-mono-code text-secondary">git pull</code> {tr('更新。')}
                            </>
                          ) : (
                            <>
                              {tr('主控台与后台服务 · 来源 GitHub Releases（')}
                              {muhoUpdate?.repo ?? 'AjaxZhan/muho'}）
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {muhoUpdate?.release?.body && (
                        <button
                          type="button"
                          onClick={() => setShowReleaseNotes((v) => !v)}
                          className="h-8 rounded-lg px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                        >
                          {showReleaseNotes ? tr('收起日志') : tr('更新日志')}
                        </button>
                      )}
                      {muhoUpdate?.release?.htmlUrl && (
                        <a
                          href={muhoUpdate.release.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={tr('在 GitHub 查看 Release')}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-canvas/50 text-secondary hover:bg-elevated hover:text-primary transition-colors"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {muhoUpdate?.updateAvailable && !muhoUpdate.canSelfUpdate &&
                        muhoUpdate.target.startsWith('windows-') && muhoUpdate.release?.asset && (
                        <a href={muhoUpdate.release.asset.url} target="_blank" rel="noreferrer"
                          className="text-accent text-[12px] font-medium">
                          {tr('下载 ZIP')}
                        </a>
                      )}
                      {canDownloadMuho && (
                        <button
                          type="button"
                          onClick={() => void handleStartMuhoUpdate()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{tr('下载并安装')}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {muhoUpdate?.runtimeMode === 'desktop_sidecar' &&
                    muhoUpdate.updateAvailable &&
                    muhoUpdate.release &&
                    !muhoUpdate.release.asset && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-canvas/60 px-3.5 py-2 text-[12px] text-secondary">
                        <span>
                          {tr('当前 Release 未附带适配')} {muhoUpdate.target} {tr('的一键更新包，可前往 GitHub 手动下载。')}
                        </span>
                        <a
                          href={muhoUpdate.release.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                        >
                          <span>{tr('前往下载')}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}

                  {muhoUpdate?.error && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-[12px] text-rose-600 dark:text-rose-400">
                      {muhoUpdate.error}
                    </div>
                  )}

                  {showReleaseNotes && muhoUpdate?.release?.body && (
                    <div className="rounded-lg border border-hairline bg-canvas/60 p-3 font-mono-code text-[11.5px] text-secondary whitespace-pre-wrap max-h-48 overflow-y-auto">
                      {muhoUpdate.release.body}
                    </div>
                  )}
                </div>

                {/* Row 2: hc-core Terminal Engine */}
                <div className="p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary">
                        <Terminal className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-primary">
                            {tr('hc-core 终端引擎')}
                          </span>
                          <span className="font-mono-code text-[12px] text-secondary">
                            {hcCheck ? (hcCheck.currentVersion ?? tr('未检测到')) : tr('检测中…')}
                          </span>
                          {hcCheck?.updateAvailable && hcCheck.latestVersion ? (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                              {tr('可更新至')} {hcCheck.latestVersion}
                            </span>
                          ) : hcCheck?.currentVersion && hcCheck.latestVersion ? (
                            <span className="text-[11.5px] text-muted">{tr('已是最新')}</span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[12px] text-muted">
                          {tr('负责本机与远端终端会话托管，更新期间运行中的终端保持不断开。')}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={updatingHc}
                      onClick={() => void handleUpdateHcLocal(false)}
                      className={
                        hcCheck?.updateAvailable
                          ? 'inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0'
                          : 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer shrink-0'
                      }
                    >
                      <Download className={`h-3.5 w-3.5 ${updatingHc ? 'animate-bounce' : ''}`} />
                      <span>
                        {updatingHc
                          ? tr('正在更新…')
                          : hcCheck?.updateAvailable
                            ? tr('更新至 {0}', hcCheck.latestVersion)
                            : tr('更新引擎')}
                      </span>
                    </button>
                  </div>

                  {hcCheck?.error && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                      {tr('版本清单检测告警：')}{hcCheck.error}
                    </div>
                  )}

                  {/* Remote Machines hc-core sync (only when remote machines exist) */}
                  {hcCheck && (hcCheck.remoteMachines ?? []).length > 0 && (
                    <div className="rounded-xl border border-hairline bg-canvas/50 overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-3.5 py-2">
                        <span className="text-[12px] font-medium text-secondary">
                          {tr('远端机器引擎版本 (')}{(hcCheck.remoteMachines ?? []).length})
                        </span>
                        {outdatedRemoteMachines.length > 0 && (
                          <button
                            type="button"
                            disabled={updatingHc}
                            onClick={() => void handleUpdateHcLocal(true)}
                            className="text-[12px] font-medium text-accent hover:underline disabled:opacity-50 cursor-pointer"
                          >
                            {tr('一键更新本机并同步')} {outdatedRemoteMachines.length} {tr('台落后机器')}
                          </button>
                        )}
                      </div>
                      <div className="divide-y divide-hairline">
                        {hcCheck.remoteMachines.map((rm) => {
                          const st = formatMachineState(rm.state);
                          return (
                            <div
                              key={rm.name}
                              className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12.5px]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${st.dotClass}`} />
                                <span className="font-mono-code text-primary truncate">
                                  {rm.name}
                                </span>
                                <span className={`text-[11px] shrink-0 ${st.textClass}`}>
                                  {st.label}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="font-mono-code text-[12px] text-secondary">
                                  {rm.hcVersion ?? tr('未知')}
                                </span>
                                {rm.outdated && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                                    {tr('落后')}
                                  </span>
                                )}
                                {rm.state === 'connected' && (
                                  <button
                                    type="button"
                                    disabled={updatingRemoteHc === rm.name}
                                    onClick={() => void handleSyncRemoteHc(rm.name)}
                                    className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
                                  >
                                    {updatingRemoteHc === rm.name ? tr('同步中…') : tr('同步')}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Local Agent Harness CLI Updates Card */}
              <div className="rounded-xl border border-hairline bg-surface overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-4 py-3.5 sm:px-5">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary">
                      <Package className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-semibold text-primary">
                          {tr('本地 Agent Harness')}
                        </span>
                        {harnessUpdateCount > 0 && (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                            {harnessUpdateCount} {tr('个可更新')}
                          </span>
                        )}
                        {totalStaleHarnessNodes > 0 && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            {totalStaleHarnessNodes} {tr('个旧版节点待刷新')}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] text-muted">
                        {tr('检测并就地升级本机 Coding CLI；升级后可无损重启并恢复仍运行旧版的节点会话。')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={checkingHarnesses}
                    onClick={() => void loadHarnessUpdateCheck(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${checkingHarnesses ? 'animate-spin' : ''}`} />
                    <span>{checkingHarnesses ? tr('检测中…') : tr('检测更新')}</span>
                  </button>
                </div>

                {!harnessCheck ? (
                  <div className="px-5 py-4 text-[12.5px] text-muted">
                    {checkingHarnesses
                      ? tr('正在探测本机已安装的 Harness CLI 版本…')
                      : tr('点击右上角「检测更新」扫描本机 Harness CLI。')}
                  </div>
                ) : installedHarnesses.length === 0 ? (
                  <div className="px-5 py-4 text-[12.5px] text-muted">
                    {tr('当前主机 PATH 中未检测到已安装的 Coding Harness CLI（Codex / Claude Code / AGY / Kimi / Pi / OpenCode / OMP / MiniMax Code）。')}
                  </div>
                ) : (
                  <div className="divide-y divide-hairline">
                    {installedHarnesses.map((h) => {
                      const isUpdating = Boolean(updatingHarnesses[h.client] || h.updating);
                      const staleNodes = h.staleNodes ?? [];
                      const batchRefreshKey = `${h.client}:all`;
                      const idleStaleCount = staleNodes.filter((s) => s.status !== 'working').length;
                      const copyKey = `harness-cmd-${h.client}`;
                      const showOutput = Boolean(expandedHarnessOutput[h.client]);

                      return (
                        <div key={h.client} className="p-4 sm:px-5 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-canvas/60">
                                <NodeAppIcon
                                  node={{ agent: { client: h.client, sessionId: '', role: '' }, runningApp: h.client }}
                                  className="h-4 w-4"
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[13.5px] font-semibold text-primary">
                                    {h.displayName}
                                  </span>
                                  <span className="font-mono-code text-[12px] text-secondary">
                                    {h.currentVersion ? `v${h.currentVersion}` : tr('版本未知')}
                                  </span>
                                  {h.updateAvailable && h.latestVersion ? (
                                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                      {tr('可更新至 v')}{h.latestVersion}
                                    </span>
                                  ) : h.versionCheckSource === 'self_managed' ? (
                                    <span className="rounded-md bg-elevated px-1.5 py-0.5 text-[10.5px] text-muted">
                                      {tr('内置更新器')}
                                    </span>
                                  ) : h.latestVersion ? (
                                    <span className="text-[11.5px] text-muted">{tr('已是最新')}</span>
                                  ) : null}
                                  <span className="rounded-md border border-hairline bg-canvas/60 px-1.5 py-0.5 text-[10.5px] text-muted">
                                    {formatInstallMethodLabel(h.installMethod)}
                                  </span>
                                  {staleNodes.length > 0 ? (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                      <AlertTriangle className="h-3 w-3" />
                                      <span>{staleNodes.length} {tr('个旧版节点')}</span>
                                    </span>
                                  ) : h.runningNodeCount > 0 ? (
                                    <span className="text-[11px] text-muted">
                                      {h.runningNodeCount} {tr('个运行中节点')}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted">
                                  {h.binaryPath && (
                                    <span
                                      title={h.resolvedPath ?? h.binaryPath}
                                      className="font-mono-code truncate max-w-[340px]"
                                    >
                                      {h.binaryPath}
                                    </span>
                                  )}
                                  <span className="text-muted/60">·</span>
                                  <code className="font-mono-code text-[11px] text-secondary">
                                    {h.updateCommand}
                                  </code>
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                title={tr('复制更新命令：{0}', h.updateCommand)}
                                onClick={() =>
                                  void handleCopy(copyKey, h.updateCommand, tr('请手动复制更新命令'))
                                }
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-canvas/50 text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                              >
                                {copiedKey === copyKey ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                              {h.lastUpdateOutput && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedHarnessOutput((prev) => ({
                                      ...prev,
                                      [h.client]: !prev[h.client],
                                    }))
                                  }
                                  className="h-8 rounded-lg px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                                >
                                  {showOutput ? tr('隐藏日志') : tr('日志')}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => void handleUpdateHarness(h)}
                                className={
                                  h.updateAvailable
                                    ? 'inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer'
                                    : 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer'
                                }
                              >
                                <Download
                                  className={`h-3.5 w-3.5 ${isUpdating ? 'animate-bounce' : ''}`}
                                />
                                <span>
                                  {isUpdating
                                    ? tr('更新中…')
                                    : h.updateAvailable && h.latestVersion
                                      ? tr('更新至 v{0}', h.latestVersion)
                                      : h.versionCheckSource === 'self_managed'
                                        ? tr('检查并更新')
                                        : tr('重新更新')}
                                </span>
                              </button>
                            </div>
                          </div>

                          {h.error && (
                            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11.5px] text-amber-700 dark:text-amber-300">
                              {tr('检测告警：')}{h.error}
                            </div>
                          )}

                          {showOutput && h.lastUpdateOutput && (
                            <pre className="rounded-lg border border-hairline bg-canvas/70 p-2.5 font-mono-code text-[11px] text-secondary whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
                              {h.lastUpdateOutput}
                            </pre>
                          )}

                          {/* Stale running nodes still using an older binary version */}
                          {staleNodes.length > 0 && (
                            <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] overflow-hidden">
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/20 px-3.5 py-2">
                                <span className="text-[12px] font-medium text-amber-800 dark:text-amber-200">
                                  {tr('以下运行中节点仍在使用旧版')} {h.displayName}{tr('（刷新将无损恢复原会话）')}
                                </span>
                                {idleStaleCount > 0 && (
                                  <button
                                    type="button"
                                    disabled={refreshingHarnessTarget !== null}
                                    onClick={() =>
                                      void handleRefreshStaleNodes(h.client, h.displayName)
                                    }
                                    className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline disabled:opacity-50 cursor-pointer"
                                  >
                                    <RotateCcw
                                      className={`h-3 w-3 ${
                                        refreshingHarnessTarget === batchRefreshKey
                                          ? 'animate-spin'
                                          : ''
                                      }`}
                                    />
                                    <span>
                                      {refreshingHarnessTarget === batchRefreshKey
                                        ? tr('正在刷新…')
                                        : tr('一键刷新 {0} 个空闲节点', idleStaleCount)}
                                    </span>
                                  </button>
                                )}
                              </div>
                              <div className="divide-y divide-amber-500/15">
                                {staleNodes.map((sn) => {
                                  const nodeKey = `${h.client}:${sn.kind}:${sn.missionId ?? ''}:${sn.nodeId}`;
                                  const isRefreshing = refreshingHarnessTarget === nodeKey;
                                  return (
                                    <div
                                      key={nodeKey}
                                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="font-medium text-primary truncate">
                                          {sn.kind === 'superagent'
                                            ? tr('SuperAgent 总控')
                                            : `${sn.missionName || sn.missionId} / ${sn.nodeName}`}
                                        </span>
                                        {sn.status === 'working' && (
                                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                                            {tr('工作中')}
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-2.5 shrink-0">
                                        <span className="font-mono-code text-[11.5px] text-secondary">
                                          v{sn.runningVersion} → v{sn.installedVersion}
                                        </span>
                                        <button
                                          type="button"
                                          disabled={refreshingHarnessTarget !== null}
                                          onClick={() =>
                                            void handleRefreshStaleNodes(
                                              h.client,
                                              h.displayName,
                                              sn,
                                            )
                                          }
                                          className="inline-flex h-6.5 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[11.5px] font-medium text-primary hover:bg-elevated disabled:opacity-50 transition-colors cursor-pointer"
                                        >
                                          <RotateCcw
                                            className={`h-3 w-3 ${isRefreshing ? 'animate-spin' : ''}`}
                                          />
                                          <span>{isRefreshing ? tr('刷新中…') : tr('刷新会话')}</span>
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Collapsible Uninstalled Harnesses */}
                {uninstalledHarnesses.length > 0 && (
                  <div className="border-t border-hairline bg-canvas/35">
                    <button
                      type="button"
                      onClick={() => setShowUninstalledHarnesses((v) => !v)}
                      className="flex w-full items-center justify-between px-4 py-2.5 sm:px-5 text-[12px] text-muted hover:text-primary transition-colors cursor-pointer"
                    >
                      <span>
                        {tr('未安装的 Harness（{0}）：', uninstalledHarnesses.length)}
                        {uninstalledHarnesses.map((u) => u.displayName).join(tr('、'))}
                      </span>
                      {showUninstalledHarnesses ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                      )}
                    </button>
                    {showUninstalledHarnesses && (
                      <div className="divide-y divide-hairline border-t border-hairline px-4 sm:px-5">
                        {uninstalledHarnesses.map((u) => {
                          const installKey = `harness-install-${u.client}`;
                          return (
                            <div
                              key={u.client}
                              className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[12px]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <NodeAppIcon
                                  node={{ agent: { client: u.client, sessionId: '', role: '' }, runningApp: u.client }}
                                  className="h-3.5 w-3.5 opacity-60"
                                />
                                <span className="font-medium text-secondary">{u.displayName}</span>
                                <code className="font-mono-code text-[11px] text-muted truncate">
                                  {u.installCommand}
                                </code>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopy(installKey, u.installCommand, tr('请手动复制安装命令'))
                                }
                                className="inline-flex h-6.5 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer shrink-0"
                              >
                                {copiedKey === installKey ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-500" />
                                    <span>{tr('已复制')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    <span>{tr('复制安装命令')}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Update Preferences */}
              {muhoUpdate?.config && (
                <div className="rounded-xl border border-hairline bg-surface divide-y divide-hairline overflow-hidden">
                  {/* Auto-check toggle switch */}
                  <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                    <div>
                      <div className="text-[13.5px] font-medium text-primary">{tr('后台自动检查更新')}</div>
                      <div className="mt-0.5 text-[12px] text-muted">
                        {tr('定期检测 GitHub Releases 并仅作提醒，绝不在未经确认时自动重启。')}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(muhoUpdate.config.autoCheck)}
                      onClick={async () => {
                        const next = await daemonApi
                          .updateMuhoUpdateConfig({ autoCheck: !muhoUpdate.config?.autoCheck })
                          .catch(() => null);
                        if (next) setMuhoUpdate(next);
                      }}
                      className={`relative inline-flex h-5.5 w-10 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                        muhoUpdate.config.autoCheck
                          ? 'border-transparent bg-[var(--accent)]'
                          : 'border-hairline bg-elevated'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full transition-transform ${
                          muhoUpdate.config.autoCheck
                            ? 'translate-x-5 bg-[var(--accent-fg)]'
                            : 'translate-x-0.5 bg-white dark:bg-zinc-300 shadow-xs'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Release channel segmented pill */}
                  <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5">
                    <div>
                      <div className="text-[13.5px] font-medium text-primary">{tr('更新通道')}</div>
                      <div className="mt-0.5 text-[12px] text-muted">
                        {tr('稳定版适合日常使用；预览版可提前体验新功能。')}
                      </div>
                    </div>
                    <div className="inline-flex items-center rounded-lg bg-rail p-0.5 text-[12px]">
                      {(
                        [
                          { id: 'stable', label: tr('稳定版') },
                          { id: 'prerelease', label: tr('预览版') },
                        ] as const
                      ).map((ch) => {
                        const active = muhoUpdate.config.channel === ch.id;
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={async () => {
                              if (active) return;
                              const next = await daemonApi
                                .updateMuhoUpdateConfig({ channel: ch.id })
                                .catch(() => null);
                              if (next) setMuhoUpdate(next);
                            }}
                            className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                              active
                                ? 'bg-surface text-primary font-medium shadow-xs'
                                : 'text-secondary hover:text-primary'
                            }`}
                          >
                            {ch.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: REMOTE ACCESS & REVOCABLE TOKENS */}
      {activeTab === 'remote' && (
        <div className="space-y-4">
          {/* Pairing & Connection Methods */}
          <div className="rounded-xl border border-hairline bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[14.5px] font-semibold text-primary">{tr('配对新设备')}</h2>
                  {systemInfo?.serverDisplayName && (
                    <span className="rounded-md border border-hairline bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-secondary">
                      {systemInfo.serverDisplayName}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[12.5px] text-muted">
                  {tr('让其他电脑安全接入本机 Muho Server。支持 SSH 隧道（无需暴露端口）或 5 分钟一次性配对码直连。')}
                </p>
              </div>
              <button
                type="button"
                disabled={!daemonConnected || pairingLoading}
                onClick={() => void handleGeneratePairing()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{pairingLoading ? tr('生成中…') : tr('生成一次性配对串')}</span>
              </button>
            </div>

            {pairingUri && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.06] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[12px]">
                    <span className="font-medium text-primary">{tr('一次性 Direct 配对串已就绪')}</span>
                    <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-600 dark:text-sky-400">
                      {tr('5 分钟有效 · 单次使用')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy('pair-uri', pairingUri, tr('请手动选中上方配对串复制'))
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                    >
                      {copiedKey === 'pair-uri' ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedKey === 'pair-uri' ? tr('已复制') : tr('复制')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPairingUri(null)}
                      title={tr('隐藏配对串')}
                      className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="break-all rounded-lg border border-hairline bg-canvas px-3 py-2 font-mono-code text-[11.5px] text-primary select-all">
                  {pairingUri}
                </div>
              </div>
            )}

            {/* Recommended SSH quick command */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-canvas/50 px-3.5 py-2.5 text-[12px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="shrink-0 text-muted">{tr('推荐 SSH 接入：')}</span>
                <code className="font-mono-code text-[11.5px] text-secondary truncate">
                  {sshQuickCmd}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('ssh-cmd', sshQuickCmd)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                {copiedKey === 'ssh-cmd' ? (
                  <Check className="h-3 w-3 text-emerald-500" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedKey === 'ssh-cmd' ? tr('已复制') : tr('复制命令')}</span>
              </button>
            </div>
          </div>

          {/* Authorized Devices / Client Tokens */}
          <div className="rounded-xl border border-hairline bg-surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-3.5">
              <div className="flex items-center gap-2">
                <h3 className="text-[13.5px] font-semibold text-primary">{tr('已授权设备')}</h3>
                <span className="rounded-full bg-elevated px-2 py-0.5 font-mono-code text-[11px] text-secondary">
                  {activeTokens.length} {tr('台生效中')}
                </span>
              </div>
              <span className="text-[11.5px] text-muted">
                {tr('吊销令牌后，对应设备的终端会话将立即断开')}
              </span>
            </div>

            {activeTokens.length === 0 ? (
              <div className="px-5 py-8 text-center space-y-1.5">
                <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-elevated text-muted">
                  <Laptop className="h-4 w-4" />
                </div>
                <div className="text-[13px] font-medium text-secondary">{tr('暂无已授权的远程设备')}</div>
                <div className="text-[12px] text-muted">
                  {tr('可通过上方按钮生成配对串，或在其他电脑运行 SSH 接入命令完成配对。')}
                </div>
              </div>
            ) : (
              <div className="divide-y divide-hairline">
                {activeTokens.map((tok) => {
                  const confirming = confirmRevokeId === tok.id;
                  const busy = revokingId === tok.id;
                  return (
                    <div
                      key={tok.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary">
                          <Laptop className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-medium text-primary">
                              {tok.name}
                            </span>
                            <span className="font-mono-code text-[11px] text-muted">{tok.id}</span>
                            <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                              {tr('生效中')}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-muted">
                            {tr('设备 ID：')}{tok.client_machine_id || tr('未标注')} {tr('· 创建于')}{' '}
                            {new Date(tok.created_at).toLocaleString(getLocale())}
                            {tok.last_used_at
                              ? tr(' · 最近活跃 {0}', new Date(tok.last_used_at).toLocaleString(getLocale()))
                              : ''}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {confirming ? (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmRevokeId(null)}
                              className="h-7.5 rounded-lg border border-hairline bg-canvas px-2.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                            >
                              {tr('取消')}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRevokeServerToken(tok.id)}
                              className="inline-flex h-7.5 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[11.5px] font-medium text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{busy ? tr('吊销中…') : tr('确认吊销')}</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeId(tok.id)}
                            className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-hairline bg-canvas/50 px-2.5 text-[11.5px] text-secondary hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-500 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>{tr('吊销')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Collapsible Revoked Token History */}
            {revokedTokens.length > 0 && (
              <div className="border-t border-hairline bg-canvas/40">
                <button
                  type="button"
                  onClick={() => setShowRevokedHistory((v) => !v)}
                  className="flex w-full items-center justify-between px-5 py-2.5 text-[12px] text-muted hover:text-secondary transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {showRevokedHistory ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    <span>{tr('已吊销的历史令牌 (')}{revokedTokens.length})</span>
                  </span>
                </button>
                {showRevokedHistory && (
                  <div className="divide-y divide-hairline border-t border-hairline">
                    {revokedTokens.map((tok) => (
                      <div
                        key={tok.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-[12px] opacity-70"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-secondary line-through">
                              {tok.name}
                            </span>
                            <span className="font-mono-code text-[11px] text-muted">{tok.id}</span>
                            <span className="rounded-full bg-rose-500/12 px-1.5 py-0.5 text-[10px] font-medium text-rose-500">
                              {tr('已吊销')}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-muted">
                            {tr('创建于')} {new Date(tok.created_at).toLocaleString(getLocale())}
                            {tok.revoked_at
                              ? tr(' · 吊销于 {0}', new Date(tok.revoked_at).toLocaleString(getLocale()))
                              : ''}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: RUNTIME SERVICES & DIAGNOSTICS */}
      {activeTab === 'runtime' && (
        <div className="space-y-4">
          {/* Managed Background Services */}
          <div className="space-y-2">
            <div className="rounded-xl border border-hairline bg-surface divide-y divide-hairline overflow-hidden">
              {/* Service 1: Muho Server */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary">
                    <Server className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-primary">Muho Server</span>
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-emerald-600 dark:text-emerald-400">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            daemonConnected ? 'bg-emerald-500' : 'bg-zinc-400'
                          }`}
                        />
                        <span>{daemonConnected ? tr('运行中') : tr('未连接')}</span>
                      </span>
                      {systemInfo && (
                        <span className="font-mono-code text-[11.5px] text-muted">
                          PID {systemInfo.pid}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {systemInfo
                        ? tr('主控后台服务 · 已运行 {0} · 负责任务编排与控制台接口', formatUptime(systemInfo.uptimeSec))
                        : tr('主控后台服务 · 负责任务编排、状态同步与控制台接口')}
                    </p>
                  </div>
                </div>

                {onRestartDaemon && (
                  <button
                    type="button"
                    disabled={!daemonConnected || restartingDaemon}
                    onClick={async () => {
                      await onRestartDaemon();
                      await onRefreshSystemInfo();
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  >
                    <RotateCcw className={`h-3.5 w-3.5 ${restartingDaemon ? 'animate-spin' : ''}`} />
                    <span>{restartingDaemon ? tr('正在重启…') : tr('重启服务')}</span>
                  </button>
                )}
              </div>

              {/* Service 2: hc-core Engine */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary">
                    <Terminal className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-primary">
                        {tr('hc-core 终端引擎')}
                      </span>
                      {hcCheck?.currentVersion && (
                        <span className="font-mono-code text-[11.5px] text-secondary">
                          {hcCheck.currentVersion}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {hcCheck
                        ? tr('当前托管 {0} 个活跃终端 · {1} 个已结束', hcCheck.liveTerminals, hcCheck.finishedTerminals)
                        : tr('负责本机与远端 PTY 终端会话持久化')}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!daemonConnected || restartingHc || updatingHc}
                  onClick={() => void handleRestartHcLocal()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-canvas/50 px-3 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                >
                  <RotateCcw className={`h-3.5 w-3.5 ${restartingHc ? 'animate-spin' : ''}`} />
                  <span>{restartingHc ? tr('重启中…') : tr('重启引擎')}</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 px-1 text-[11.5px] text-muted">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{tr('所有 Agent 与纯终端均由底层引擎独立保活，重启上述服务不会中断运行中的会话。')}</span>
            </div>
          </div>

          {/* Environment & Diagnostics Key-Value Card */}
          <div className="rounded-xl border border-hairline bg-surface p-5 space-y-3.5">
            <h3 className="text-[13px] font-semibold text-primary">{tr('运行环境与诊断信息')}</h3>

            {!daemonConnected ? (
              <div className="text-[12.5px] text-muted">
                {tr('当前处于离线模式，未获取到本机运行环境信息。')}
              </div>
            ) : !systemInfo ? (
              <div className="text-[12.5px] text-muted">{tr('正在加载运行环境信息…')}</div>
            ) : (
              <dl className="space-y-2.5 text-[12.5px]">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted shrink-0">{tr('当前版本')}</dt>
                  <dd className="font-mono-code text-primary text-right">
                    v{systemInfo.version}
                    {systemInfo.commitSha ? (
                      <span className="ml-1.5 text-muted">
                        ({systemInfo.commitSha.slice(0, 7)})
                      </span>
                    ) : null}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted shrink-0">{tr('运行模式')}</dt>
                  <dd className="text-primary text-right">
                    {formatRuntimeModeLabel(systemInfo.runtimeMode)}
                    <span className="ml-1.5 font-mono-code text-[11.5px] text-muted">
                      ({systemInfo.runtimeMode})
                    </span>
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted shrink-0">{tr('系统平台')}</dt>
                  <dd className="font-mono-code text-primary text-right">
                    {muhoUpdate?.target ?? `${systemInfo.platform}/${systemInfo.arch}`}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted shrink-0">{tr('监听地址')}</dt>
                  <dd className="flex items-center gap-2 min-w-0">
                    <span className="font-mono-code text-primary truncate">{systemInfo.url}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy('url', systemInfo.url)}
                      title={tr('复制监听地址')}
                      className="text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
                    >
                      {copiedKey === 'url' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted shrink-0">{tr('数据目录 (MUHO_HOME)')}</dt>
                  <dd className="flex items-center gap-2 min-w-0">
                    <span
                      className="font-mono-code text-primary truncate"
                      title={systemInfo.muhoHome}
                    >
                      {systemInfo.muhoHome}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy('muho-home', systemInfo.muhoHome)}
                      title={tr('复制数据目录路径')}
                      className="text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
                    >
                      {copiedKey === 'muho-home' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </dd>
                </div>

                {systemInfo.serverDisplayName && (
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-muted shrink-0">{tr('服务端名称')}</dt>
                    <dd className="font-mono-code text-primary text-right">
                      {systemInfo.serverDisplayName}
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
