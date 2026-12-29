import React from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  HarnessUpdateCheckResult,
  HcUpdateCheckResult,
  MuhoUpdateStatus,
} from '../api/daemonClient';
import type { HarnessClient } from '../types/muho';
import { tr } from '../i18n';

export const IGNORED_COMPONENT_UPDATE_STORAGE_KEY = 'muho_dismissed_component_update_v1';
export const DISMISSED_UPDATE_NOTICE_SESSION_KEY = 'muho_dismissed_update_notice_keys_v1';

export interface ComponentUpdateProgress {
  active: boolean;
  total: number;
  completed: number;
  currentLabel: string;
}

export interface ComponentUpdateSummary {
  id: string;
  updatedLabels: string[];
  failedLabels: string[];
  idleStaleClients: HarnessClient[];
  idleStaleCount: number;
  workingStaleCount: number;
}

export interface ComponentAvailableNotice {
  kind: 'components_available';
  key: string;
  fingerprint: string;
  canAutoUpdate: boolean;
  hc: { currentVersion: string | null; latestVersion: string } | null;
  harnesses: Array<{
    client: HarnessClient;
    displayName: string;
    currentVersion: string | null;
    latestVersion: string;
    canAutoUpdate: boolean;
  }>;
}

export type UpdateNoticeModel =
  | {
      kind: 'ready_to_restart';
      key: string;
      version: string;
      runtimeMode: MuhoUpdateStatus['runtimeMode'];
    }
  | {
      kind: 'in_progress';
      key: string;
      version: string | null;
      phase: 'downloading' | 'verifying' | 'installing';
      progressPercent: number;
      message: string | null;
    }
  | {
      kind: 'components_updating';
      key: string;
      total: number;
      completed: number;
      currentLabel: string;
    }
  | {
      kind: 'components_updated';
      key: string;
      summary: ComponentUpdateSummary;
    }
  | {
      kind: 'muho_available';
      key: string;
      currentVersion: string;
      latestVersion: string;
      canSelfUpdateNow: boolean;
      extraComponentCount: number;
    }
  | ComponentAvailableNotice;

export interface ResolveUpdateNoticeInput {
  muhoUpdate: MuhoUpdateStatus | null | undefined;
  hcUpdate: HcUpdateCheckResult | null | undefined;
  harnessUpdate: HarnessUpdateCheckResult | null | undefined;
  componentUpdateProgress?: ComponentUpdateProgress | null;
  componentUpdateSummary?: ComponentUpdateSummary | null;
  dismissedKeys?: ReadonlySet<string>;
  ignoredComponentFingerprint?: string | null;
}

export function resolveUpdateNotice({
  muhoUpdate,
  hcUpdate,
  harnessUpdate,
  componentUpdateProgress,
  componentUpdateSummary,
  dismissedKeys,
  ignoredComponentFingerprint,
}: ResolveUpdateNoticeInput): UpdateNoticeModel | null {
  const isDismissed = (key: string) => Boolean(dismissedKeys?.has(key));

  // 1. Highest priority: downloaded & verified Muho update waiting for user restart
  if (muhoUpdate?.phase === 'ready_to_restart') {
    const version = (muhoUpdate.installedVersion || muhoUpdate.latestVersion || '').trim();
    const key = `ready:${version || 'pending'}`;
    if (isDismissed(key)) return null;
    return {
      kind: 'ready_to_restart',
      key,
      version: version || muhoUpdate.currentVersion,
      runtimeMode: muhoUpdate.runtimeMode,
    };
  }

  // 2. Active Muho update progress (download / verify / install)
  if (
    muhoUpdate &&
    (muhoUpdate.phase === 'downloading' ||
      muhoUpdate.phase === 'verifying' ||
      muhoUpdate.phase === 'installing')
  ) {
    const version = muhoUpdate.latestVersion?.trim() || null;
    const key = `progress:${version || 'active'}`;
    if (isDismissed(key)) return null;
    return {
      kind: 'in_progress',
      key,
      version,
      phase: muhoUpdate.phase,
      progressPercent: Math.min(100, Math.max(0, Math.round(muhoUpdate.progressPercent || 0))),
      message: muhoUpdate.message ?? null,
    };
  }

  // 3. Active background component update progress (hc-core / local Harnesses)
  if (componentUpdateProgress?.active) {
    const key = `components-updating:${componentUpdateProgress.total}`;
    if (isDismissed(key)) return null;
    return {
      kind: 'components_updating',
      key,
      total: Math.max(1, componentUpdateProgress.total),
      completed: Math.min(
        Math.max(0, componentUpdateProgress.completed),
        Math.max(1, componentUpdateProgress.total),
      ),
      currentLabel: componentUpdateProgress.currentLabel,
    };
  }

  // 4. Post-update prompt asking whether to restart idle old sessions
  if (
    componentUpdateSummary &&
    (componentUpdateSummary.idleStaleCount > 0 || componentUpdateSummary.workingStaleCount > 0)
  ) {
    const key = `components-updated:${componentUpdateSummary.id}`;
    if (isDismissed(key)) return null;
    return {
      kind: 'components_updated',
      key,
      summary: componentUpdateSummary,
    };
  }

  // Collect component updates (hc-core + local Agent Harness CLIs)
  const hcAvailable =
    hcUpdate?.updateAvailable && hcUpdate.latestVersion?.trim()
      ? {
          currentVersion: hcUpdate.currentVersion ?? null,
          latestVersion: hcUpdate.latestVersion.trim(),
        }
      : null;

  const harnessUpdates = (harnessUpdate?.harnesses ?? [])
    .filter((h): h is typeof h & { latestVersion: string } =>
      Boolean(h && h.installed && h.updateAvailable && h.latestVersion?.trim()),
    )
    .map((h) => ({
      client: h.client,
      displayName: h.displayName || h.client,
      currentVersion: h.currentVersion ?? null,
      latestVersion: h.latestVersion.trim(),
      canAutoUpdate: Boolean(h.canAutoUpdate),
    }))
    .sort((a, b) => a.client.localeCompare(b.client));

  const extraComponentCount = (hcAvailable ? 1 : 0) + harnessUpdates.length;

  // 5. New Muho version available (respects server-persisted skippedVersion)
  const muhoLatest = muhoUpdate?.latestVersion?.trim() || '';
  const muhoSkipped = muhoUpdate?.config?.skippedVersion?.trim() || null;
  if (muhoUpdate?.updateAvailable && muhoLatest && muhoSkipped !== muhoLatest) {
    const key = `muho:${muhoLatest}`;
    if (isDismissed(key)) return null;
    return {
      kind: 'muho_available',
      key,
      currentVersion: muhoUpdate.currentVersion,
      latestVersion: muhoLatest,
      canSelfUpdateNow: Boolean(muhoUpdate.canSelfUpdate && muhoUpdate.release?.asset),
      extraComponentCount,
    };
  }

  // 6. Component-only updates (hc-core and/or local Harnesses)
  if (extraComponentCount > 0) {
    const fingerprintParts: string[] = [];
    if (hcAvailable) {
      fingerprintParts.push(`hc=${hcAvailable.latestVersion}`);
    }
    for (const h of harnessUpdates) {
      fingerprintParts.push(`${h.client}=${h.latestVersion}`);
    }
    const fingerprint = fingerprintParts.join('|');
    if (ignoredComponentFingerprint && ignoredComponentFingerprint === fingerprint) {
      return null;
    }
    const key = `components:${fingerprint}`;
    if (isDismissed(key)) return null;
    const canAutoUpdate = Boolean(hcAvailable || harnessUpdates.some((h) => h.canAutoUpdate));
    return {
      kind: 'components_available',
      key,
      fingerprint,
      canAutoUpdate,
      hc: hcAvailable,
      harnesses: harnessUpdates,
    };
  }

  return null;
}

export interface UpdateNoticeCardProps {
  notice: UpdateNoticeModel;
  isRemoteServer?: boolean;
  startingUpdate?: boolean;
  restarting?: boolean;
  refreshingIdleSessions?: boolean;
  onStartMuhoUpdate: (version: string) => void;
  onStartComponentUpdates?: (notice: ComponentAvailableNotice) => void;
  onRestartIdleSessions?: (summary: ComponentUpdateSummary) => void;
  onDismissComponentSummary?: () => void;
  onRestartToApply: () => void;
  onOpenUpdates: () => void;
  onSkipMuhoVersion: (version: string) => void;
  onIgnoreComponents: (fingerprint: string) => void;
  onDismiss: (key: string) => void;
}

export const UpdateNoticeCard: React.FC<UpdateNoticeCardProps> = ({
  notice,
  isRemoteServer = false,
  startingUpdate = false,
  restarting = false,
  refreshingIdleSessions = false,
  onStartMuhoUpdate,
  onStartComponentUpdates,
  onRestartIdleSessions,
  onDismissComponentSummary,
  onRestartToApply,
  onOpenUpdates,
  onSkipMuhoVersion,
  onIgnoreComponents,
  onDismiss,
}) => {
  if (notice.kind === 'ready_to_restart') {
    const restartLabel = restarting
      ? tr('正在重启…')
      : isRemoteServer
        ? tr('立即重启远端 Server')
        : tr('立即重启');

    return (
      <div
        role="status"
        aria-live="polite"
        data-update-notice={notice.kind}
        className="muho-popover muho-update-card-in pointer-events-auto w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <RotateCcw className={`h-3.5 w-3.5 ${restarting ? 'animate-spin' : ''}`} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-primary leading-snug">
                {tr('Muho v{0} 已就绪', notice.version)}
              </div>
              <button
                type="button"
                aria-label={tr('关闭更新提示')}
                onClick={() => onDismiss(notice.key)}
                className="text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-0.5 text-[11px] text-secondary leading-relaxed">
              {isRemoteServer
                ? tr('重启远端 Server 后生效，运行中的终端不受影响。')
                : tr('重启即可生效，运行中的终端不受影响。')}
            </p>
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                disabled={restarting}
                onClick={onRestartToApply}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
              >
                <RotateCcw className={`h-3 w-3 ${restarting ? 'animate-spin' : ''}`} />
                <span>{restartLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => onDismiss(notice.key)}
                className="h-7 rounded-lg px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                {tr('稍后')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (notice.kind === 'in_progress') {
    const phaseText =
      notice.message ||
      (notice.phase === 'downloading'
        ? tr('正在下载更新包…')
        : notice.phase === 'verifying'
          ? tr('正在校验 SHA-256…')
          : tr('正在安装更新…'));

    return (
      <div
        role="status"
        aria-live="polite"
        data-update-notice={notice.kind}
        className="muho-popover muho-update-card-in pointer-events-auto w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-primary truncate">
                {notice.version
                  ? tr('正在更新 Muho v{0}', notice.version)
                  : tr('正在更新 Muho')}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono-code text-[11px] text-secondary">
                  {notice.progressPercent}%
                </span>
                <button
                  type="button"
                  aria-label={tr('关闭更新提示')}
                  onClick={() => onDismiss(notice.key)}
                  className="text-muted hover:text-primary transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-300"
                style={{ width: `${notice.progressPercent}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <p className="text-[11px] text-secondary truncate">{phaseText}</p>
              <button
                type="button"
                onClick={onOpenUpdates}
                className="shrink-0 text-[11px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
              >
                {tr('详情')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (notice.kind === 'components_updating') {
    const pct = Math.min(
      95,
      Math.max(15, Math.round(((notice.completed + 0.35) / notice.total) * 100)),
    );

    return (
      <div
        role="status"
        aria-live="polite"
        data-update-notice={notice.kind}
        className="muho-popover muho-update-card-in pointer-events-auto w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-primary truncate">
                {tr('正在后台更新组件')}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono-code text-[11px] text-secondary">
                  {Math.min(notice.completed + 1, notice.total)}/{notice.total}
                </span>
                <button
                  type="button"
                  aria-label={tr('关闭更新提示')}
                  onClick={() => onDismiss(notice.key)}
                  className="text-muted hover:text-primary transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <p className="text-[11px] text-secondary truncate">
                {tr('正在更新 {0}…', notice.currentLabel)}
              </p>
              <button
                type="button"
                onClick={onOpenUpdates}
                className="shrink-0 text-[11px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
              >
                {tr('详情')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (notice.kind === 'components_updated') {
    const { summary } = notice;
    const firstUpdated = summary.updatedLabels[0];
    const title =
      summary.updatedLabels.length === 1 && firstUpdated
        ? tr('{0} 已更新', firstUpdated)
        : summary.updatedLabels.length > 1
          ? tr('已完成 {0} 项组件更新', summary.updatedLabels.length)
          : tr('组件更新完成');
    const hasIdle = summary.idleStaleCount > 0;
    const description = hasIdle
      ? summary.workingStaleCount > 0
        ? tr(
            '有 {0} 个空闲旧会话可无损重启（{1} 个运行中会话不受影响）',
            summary.idleStaleCount,
            summary.workingStaleCount,
          )
        : tr('有 {0} 个空闲旧会话，重启后生效且保留原上下文', summary.idleStaleCount)
      : tr('有 {0} 个旧会话正在执行，空闲后可在「系统与更新」中重启', summary.workingStaleCount);

    const dismissSummary = () => {
      if (onDismissComponentSummary) {
        onDismissComponentSummary();
      } else {
        onDismiss(notice.key);
      }
    };

    return (
      <div
        role="status"
        aria-live="polite"
        data-update-notice={notice.kind}
        className="muho-popover muho-update-card-in pointer-events-auto w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-primary leading-snug">{title}</div>
              <button
                type="button"
                aria-label={tr('关闭更新提示')}
                onClick={dismissSummary}
                className="text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-0.5 text-[11px] text-secondary leading-relaxed">{description}</p>
            <div className="mt-2.5 flex items-center gap-2">
              {hasIdle && onRestartIdleSessions ? (
                <>
                  <button
                    type="button"
                    disabled={refreshingIdleSessions}
                    onClick={() => onRestartIdleSessions(summary)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                  >
                    <RotateCcw
                      className={`h-3 w-3 ${refreshingIdleSessions ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {refreshingIdleSessions ? tr('重启中…') : tr('重启空闲会话')}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={refreshingIdleSessions}
                    onClick={dismissSummary}
                    className="h-7 rounded-lg px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {tr('暂不')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      dismissSummary();
                      onOpenUpdates();
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <span>{tr('查看详情')}</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={dismissSummary}
                    className="h-7 rounded-lg px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    {tr('知道了')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (notice.kind === 'muho_available') {
    const versionSummary = `v${notice.currentVersion} → v${notice.latestVersion}`;
    const subtitle =
      notice.extraComponentCount > 0
        ? `${versionSummary} · ${tr('另有 {0} 项组件可更新', notice.extraComponentCount)}`
        : versionSummary;

    return (
      <div
        role="status"
        aria-live="polite"
        data-update-notice={notice.kind}
        className="muho-popover muho-update-card-in pointer-events-auto w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-primary leading-snug">
                {tr('发现新版本 Muho v{0}', notice.latestVersion)}
              </div>
              <button
                type="button"
                aria-label={tr('关闭更新提示')}
                onClick={() => onDismiss(notice.key)}
                className="text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-0.5 font-mono-code text-[11px] text-secondary truncate">
              {subtitle}
            </p>
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {notice.canSelfUpdateNow ? (
                  <>
                    <button
                      type="button"
                      disabled={startingUpdate}
                      onClick={() => onStartMuhoUpdate(notice.latestVersion)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      {startingUpdate ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      <span>{startingUpdate ? tr('启动中…') : tr('帮我更新')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenUpdates}
                      className="h-7 rounded-lg px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                    >
                      {tr('详情')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenUpdates}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <span>{tr('查看更新')}</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => onSkipMuhoVersion(notice.latestVersion)}
                className="text-[11px] text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                {tr('跳过此版本')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // components_available (hc-core and/or local Harness CLIs)
  const totalCount = (notice.hc ? 1 : 0) + notice.harnesses.length;
  const firstHarness = notice.harnesses[0];
  let title: string;
  let description: string;

  if (totalCount === 1 && notice.hc) {
    title = tr('hc-core 有新版本 {0}', notice.hc.latestVersion);
    description = notice.hc.currentVersion
      ? tr('{0} → {1}（更新不中断运行中的终端）', notice.hc.currentVersion, notice.hc.latestVersion)
      : tr('可在系统与更新中查看并升级');
  } else if (totalCount === 1 && firstHarness) {
    title = tr('{0} 有新版本 v{1}', firstHarness.displayName, firstHarness.latestVersion);
    description = firstHarness.currentVersion
      ? tr('v{0} → v{1} · 后台静默升级，不中断当前终端', firstHarness.currentVersion, firstHarness.latestVersion)
      : tr('后台静默升级，不中断当前终端');
  } else {
    title = tr('发现 {0} 项组件更新', totalCount);
    const items: string[] = [];
    if (notice.hc) {
      items.push(`hc-core ${notice.hc.latestVersion}`);
    }
    for (const h of notice.harnesses) {
      items.push(`${h.displayName} v${h.latestVersion}`);
    }
    const visible = items.slice(0, 3);
    const remaining = items.length - visible.length;
    description =
      remaining > 0
        ? `${visible.join(' · ')} · ${tr('等 {0} 项', remaining)}`
        : visible.join(' · ');
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-update-notice={notice.kind}
      className="muho-popover muho-update-card-in pointer-events-auto w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface/95 backdrop-blur-md p-3.5 shadow-xl text-[12px]"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
          <Download className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="font-semibold text-primary leading-snug">{title}</div>
            <button
              type="button"
              aria-label={tr('关闭更新提示')}
              onClick={() => onDismiss(notice.key)}
              className="text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-0.5 text-[11px] text-secondary leading-relaxed truncate" title={description}>
            {description}
          </p>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {notice.canAutoUpdate && onStartComponentUpdates ? (
                <>
                  <button
                    type="button"
                    onClick={() => onStartComponentUpdates(notice)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <Download className="h-3 w-3" />
                    <span>{tr('帮我更新')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenUpdates}
                    className="h-7 rounded-lg px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    {tr('详情')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onOpenUpdates}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <span>{tr('查看更新')}</span>
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => onIgnoreComponents(notice.fingerprint)}
              className="text-[11px] text-muted hover:text-primary transition-colors cursor-pointer shrink-0"
            >
              {tr('忽略此次')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
