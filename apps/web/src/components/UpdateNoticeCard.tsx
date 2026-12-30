import React from 'react';
import {
  ArrowUpRight,
  Download,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { MuhoUpdateStatus } from '../api/daemonClient';
import { tr } from '../i18n';

export const DISMISSED_UPDATE_NOTICE_SESSION_KEY = 'muho_dismissed_update_notice_keys_v1';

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
      kind: 'muho_available';
      key: string;
      currentVersion: string;
      latestVersion: string;
      canSelfUpdateNow: boolean;
    };

export interface ResolveUpdateNoticeInput {
  muhoUpdate: MuhoUpdateStatus | null | undefined;
  dismissedKeys?: ReadonlySet<string>;
}

export function resolveUpdateNotice({
  muhoUpdate,
  dismissedKeys,
}: ResolveUpdateNoticeInput): UpdateNoticeModel | null {
  const isDismissed = (key: string) => Boolean(dismissedKeys?.has(key));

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
    };
  }

  return null;
}

export interface UpdateNoticeCardProps {
  notice: UpdateNoticeModel;
  isRemoteServer?: boolean;
  startingUpdate?: boolean;
  restarting?: boolean;
  onStartMuhoUpdate: (version: string) => void;
  onRestartToApply: () => void;
  onOpenUpdates: () => void;
  onSkipMuhoVersion: (version: string) => void;
  onDismiss: (key: string) => void;
}

export const UpdateNoticeCard: React.FC<UpdateNoticeCardProps> = ({
  notice,
  isRemoteServer = false,
  startingUpdate = false,
  restarting = false,
  onStartMuhoUpdate,
  onRestartToApply,
  onOpenUpdates,
  onSkipMuhoVersion,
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

  const versionSummary = `v${notice.currentVersion} → v${notice.latestVersion}`;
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
            {versionSummary}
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
};
