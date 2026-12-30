import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUpFromLine,
  Check,
  CheckCircle2,
  CloudOff,
  FileWarning,
  GitMerge,
  HelpCircle,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Timer,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { Locale } from '../../i18n';
import { DiffPatchView } from './DiffPatchView';
import { computeLineDiff } from './lineDiff';
import {
  computeConflictBaseline,
  getConflictDraft,
  setConflictDraft,
} from './syncDraftStore';
import { syncTrForLocale } from './syncI18n';
import {
  canScheduleSync,
  isDefaultSelectedFile,
  isRenameNotice,
  isSchedulableSelection,
  requiresExplicitConfirm,
  requiresMergedReview,
  type OverleafFileKind,
  type OverleafPreviewFile,
  type OverleafPublishFileResult,
  type OverleafSyncPreview,
  type OverleafSyncStatus,
} from './syncTypes';

export interface SyncDiffModalContentProps {
  missionId?: string;
  generation?: string;
  locale: Locale;
  status: OverleafSyncStatus;
  preview: OverleafSyncPreview | null;
  loading: boolean;
  publishing: boolean;
  scheduling: boolean;
  cancellingSchedule: boolean;
  previewStale?: boolean;
  workspaceDirty?: boolean;
  errorMessage: string | null;
  errorNeedsReconnect?: boolean;
  publishResults: OverleafPublishFileResult[] | null;
  onRefresh: () => void;
  onPublish: (payload: {
    files: string[];
    resolutions: Record<string, string>;
    schedule: boolean;
  }) => void;
  onCancelSchedule: () => void;
  onReconnect?: () => void;
  onClose: () => void;
}

export interface SyncDiffModalProps extends SyncDiffModalContentProps {
  portal?: boolean;
}

function kindBadgeStyle(kind: OverleafFileKind): string {
  switch (kind) {
    case 'new':
      return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'merged':
      return 'bg-sky-500/12 text-sky-700 dark:text-sky-300';
    case 'conflict':
      return 'bg-amber-500/18 text-amber-800 dark:text-amber-300';
    case 'binary':
      return 'bg-purple-500/12 text-purple-700 dark:text-purple-300';
    case 'deleted':
      return 'bg-rose-500/14 text-rose-700 dark:text-rose-300';
    case 'unknown':
      return 'bg-rose-500/14 text-rose-700 dark:text-rose-300';
    case 'remote':
      return 'bg-elevated text-secondary';
    case 'local':
    default:
      return 'bg-amber-500/12 text-amber-700 dark:text-amber-300';
  }
}

function fileDiffPair(file: OverleafPreviewFile): { before: string; after: string } {
  switch (file.kind) {
    case 'new':
      return { before: '', after: file.local ?? '' };
    case 'merged':
      return { before: file.remote ?? file.base ?? '', after: file.merged ?? file.local ?? '' };
    case 'remote':
      return { before: file.base ?? file.local ?? '', after: file.remote ?? '' };
    case 'deleted':
      return { before: file.remote ?? file.base ?? '', after: '' };
    case 'conflict':
      return { before: file.base ?? '', after: file.local ?? '' };
    case 'binary':
    case 'unknown':
      return { before: '', after: '' };
    case 'local':
    default:
      return { before: file.remote ?? file.base ?? '', after: file.local ?? '' };
  }
}

function buildInitialModalState(
  files: readonly OverleafPreviewFile[],
  missionId: string,
  generation: string,
): {
  selectedPaths: Set<string>;
  resolutions: Record<string, string>;
  resolvedConflicts: Set<string>;
  activePath: string;
} {
  const selectedPaths = new Set<string>();
  const resolutions: Record<string, string> = {};
  const resolvedConflicts = new Set<string>();

  for (const file of files) {
    if (isDefaultSelectedFile(file)) {
      selectedPaths.add(file.path);
    }
    if (file.kind === 'conflict') {
      const baseline = computeConflictBaseline(file);
      const saved = getConflictDraft({
        missionId,
        generation,
        path: file.path,
        baseline,
      });
      if (saved) {
        resolutions[file.path] = saved.text;
        if (saved.resolved) {
          resolvedConflicts.add(file.path);
          if (!isRenameNotice(file)) {
            selectedPaths.add(file.path);
          }
        }
      } else {
        resolutions[file.path] = file.merged ?? file.local ?? file.remote ?? '';
      }
    }
  }

  return {
    selectedPaths,
    resolutions,
    resolvedConflicts,
    activePath: files[0]?.path ?? '',
  };
}

export const SyncDiffModalContent: React.FC<SyncDiffModalContentProps> = ({
  missionId = '',
  generation = '',
  locale,
  status,
  preview,
  loading,
  publishing,
  scheduling,
  cancellingSchedule,
  previewStale = false,
  workspaceDirty = false,
  errorMessage,
  errorNeedsReconnect = false,
  publishResults,
  onRefresh,
  onPublish,
  onCancelSchedule,
  onReconnect,
  onClose,
}) => {
  const files = preview?.files ?? [];

  const baselineByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of files) {
      if (f.kind === 'conflict') {
        map.set(f.path, computeConflictBaseline(f));
      }
    }
    return map;
  }, [files]);

  const initial = useMemo(
    () => buildInitialModalState(files, missionId, generation),
    // Only used for lazy useState initialization; updates flow via useEffect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => initial.selectedPaths);
  const [activePath, setActivePath] = useState<string>(() => initial.activePath);
  const [resolutions, setResolutions] = useState<Record<string, string>>(() => initial.resolutions);
  const [resolvedConflicts, setResolvedConflicts] = useState<Set<string>>(
    () => initial.resolvedConflicts,
  );
  const [confirmedMergedPaths, setConfirmedMergedPaths] = useState<Set<string>>(() => new Set());
  const [confirmedRiskPaths, setConfirmedRiskPaths] = useState<Set<string>>(() => new Set());
  const [mergedSubTab, setMergedSubTab] = useState<'merged' | 'local' | 'remote'>('merged');

  // Re-initialize selection and restore conflict drafts whenever preview or target changes
  useEffect(() => {
    const next = buildInitialModalState(files, missionId, generation);
    setSelectedPaths(next.selectedPaths);
    setResolutions(next.resolutions);
    setResolvedConflicts(next.resolvedConflicts);
    setConfirmedMergedPaths(new Set());
    setConfirmedRiskPaths(new Set());
    setActivePath(next.activePath);
    setMergedSubTab('merged');
  }, [preview, missionId, generation]);

  // If partial failure occurs, uncheck already succeeded files so retry targets remaining ones
  useEffect(() => {
    if (!publishResults || publishResults.length === 0) return;
    const unresolvedPaths = new Set(publishResults.filter((r) => !r.ok).map((r) => r.path));
    if (unresolvedPaths.size > 0) {
      setSelectedPaths((prev) => {
        const next = new Set<string>();
        for (const p of prev) {
          if (unresolvedPaths.has(p)) next.add(p);
        }
        return next;
      });
    }
  }, [publishResults]);

  const busy = loading || publishing || scheduling || cancellingSchedule;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const resultByPath = useMemo(() => {
    const map = new Map<string, OverleafPublishFileResult>();
    for (const item of publishResults ?? []) {
      map.set(item.path, item);
    }
    return map;
  }, [publishResults]);

  const fileStats = useMemo(() => {
    const map = new Map<string, { added: number; removed: number }>();
    for (const f of files) {
      if (f.kind === 'binary' || f.kind === 'unknown') continue;
      const pair = fileDiffPair(f);
      const diff = computeLineDiff(pair.before, pair.after, 0);
      map.set(f.path, { added: diff.added, removed: diff.removed });
    }
    return map;
  }, [files]);

  const activeFile = files.find((f) => f.path === activePath) ?? files[0] ?? null;
  const selectedList = files.filter((f) => selectedPaths.has(f.path));

  const unresolvedConflictCount = selectedList.filter(
    (f) => f.kind === 'conflict' && !resolvedConflicts.has(f.path),
  ).length;
  const unconfirmedMergedCount = selectedList.filter(
    (f) => requiresMergedReview(f.kind) && !confirmedMergedPaths.has(f.path),
  ).length;
  const unconfirmedRiskCount = selectedList.filter(
    (f) => requiresExplicitConfirm(f) && !confirmedRiskPaths.has(f.path),
  ).length;
  const hasUnknownSelected = selectedList.some((f) => f.kind === 'unknown');
  const hasSelectedConflict = selectedList.some((f) => f.kind === 'conflict');
  const hasAnyConflict = files.some((f) => f.kind === 'conflict');
  const hasRestrictedScopeFile = files.some((f) => !isDefaultSelectedFile(f));

  const ready = status.connection === 'ready';
  const canPublish =
    ready &&
    !busy &&
    !previewStale &&
    !workspaceDirty &&
    Boolean(preview?.revision) &&
    selectedList.length > 0 &&
    unresolvedConflictCount === 0 &&
    unconfirmedMergedCount === 0 &&
    unconfirmedRiskCount === 0 &&
    !hasUnknownSelected;

  const scheduleAllowed = canScheduleSync(status);
  const schedulableSelection = isSchedulableSelection(selectedList);
  const canSchedule = canPublish && scheduleAllowed && schedulableSelection && !hasAnyConflict;

  const resultSummary = useMemo(() => {
    if (!publishResults || publishResults.length === 0) return null;
    const okCount = publishResults.filter((r) => r.ok).length;
    const unverifiedCount = publishResults.filter((r) => !r.ok && r.unverified).length;
    const failCount = publishResults.filter((r) => !r.ok && !r.unverified).length;
    if (unverifiedCount === 0 && failCount === 0) return null;
    return { okCount, failCount, unverifiedCount };
  }, [publishResults]);

  const toggleSelect = (file: OverleafPreviewFile) => {
    if (file.kind === 'unknown') return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(file.path)) {
        next.delete(file.path);
      } else {
        next.add(file.path);
      }
      return next;
    });
    setActivePath(file.path);
  };

  /**
   * Select only safe, version-protected files (or already explicitly resolved/reviewed text files).
   * Never auto-selects binary, renamed, deleted, remote, or unknown items.
   */
  const selectSafeFiles = () => {
    const next = new Set<string>();
    for (const f of files) {
      if (isDefaultSelectedFile(f)) {
        next.add(f.path);
      } else if (f.kind === 'conflict' && resolvedConflicts.has(f.path) && !isRenameNotice(f)) {
        next.add(f.path);
      } else if (f.kind === 'merged' && confirmedMergedPaths.has(f.path) && !isRenameNotice(f)) {
        next.add(f.path);
      }
    }
    setSelectedPaths(next);
  };

  const clearAllFiles = () => {
    setSelectedPaths(new Set());
  };

  const updateConflictText = (file: OverleafPreviewFile, value: string, markResolved = true) => {
    setResolutions((prev) => ({ ...prev, [file.path]: value }));
    const baseline = baselineByPath.get(file.path) ?? computeConflictBaseline(file);
    setConflictDraft(
      { missionId, generation, path: file.path, baseline },
      { text: value, resolved: markResolved },
    );
    if (markResolved) {
      setResolvedConflicts((prev) => {
        const next = new Set(prev);
        next.add(file.path);
        return next;
      });
      if (!isRenameNotice(file)) {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          next.add(file.path);
          return next;
        });
      }
    }
  };

  const toggleMergedConfirm = (file: OverleafPreviewFile, checked: boolean) => {
    setConfirmedMergedPaths((prev) => {
      const next = new Set(prev);
      if (checked) next.add(file.path);
      else next.delete(file.path);
      return next;
    });
    if (checked && !isRenameNotice(file)) {
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        next.add(file.path);
        return next;
      });
    }
  };

  const toggleRiskConfirm = (path: string, checked: boolean) => {
    setConfirmedRiskPaths((prev) => {
      const next = new Set(prev);
      if (checked) next.add(path);
      else next.delete(path);
      return next;
    });
    if (checked) {
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        next.add(path);
        return next;
      });
    }
  };

  const submitPublish = (schedule: boolean) => {
    if (schedule ? !canSchedule : !canPublish) return;
    if (schedule) {
      // Scheduled sync never sends conflict resolutions and only allows local/new/merged selections.
      onPublish({
        files: selectedList.map((f) => f.path),
        resolutions: {},
        schedule: true,
      });
      return;
    }
    const selectedResolutions: Record<string, string> = {};
    for (const f of selectedList) {
      if (f.kind === 'conflict') {
        selectedResolutions[f.path] = resolutions[f.path] ?? f.merged ?? f.local ?? '';
      }
    }
    onPublish({
      files: selectedList.map((f) => f.path),
      resolutions: selectedResolutions,
      schedule: false,
    });
  };

  const title = hasAnyConflict
    ? syncTrForLocale(locale, 'diff.titleConflict')
    : syncTrForLocale(locale, 'diff.title');

  const multiFile = files.length > 1;
  const activeIsRenamed = activeFile !== null && isRenameNotice(activeFile);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="paper-sync-diff-modal"
      className={`flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl ${
        multiFile ? 'max-w-3xl' : 'max-w-xl'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          {hasAnyConflict ? (
            <GitMerge className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <ArrowUpFromLine className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
          )}
          <h2 className="truncate text-[14.5px] font-semibold text-primary">{title}</h2>
          {preview?.revision && (
            <span className="hidden rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10.5px] text-muted sm:inline">
              {preview.revision.slice(0, 8)}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={busy}
            onClick={onRefresh}
            title={syncTrForLocale(locale, 'diff.refresh')}
            aria-label={syncTrForLocale(locale, 'diff.refresh')}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:cursor-default disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title={syncTrForLocale(locale, 'diff.close')}
            aria-label={syncTrForLocale(locale, 'diff.close')}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:cursor-default disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Compact alerts */}
      {workspaceDirty && (
        <div
          role="alert"
          data-testid="paper-sync-dirty-alert"
          className="flex flex-wrap items-center gap-1.5 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12px] text-amber-800 dark:text-amber-200 sm:px-5"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{syncTrForLocale(locale, 'diff.dirtyBlock')}</span>
        </div>
      )}

      {!ready && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12px] text-amber-800 dark:text-amber-200 sm:px-5">
          <div className="flex items-center gap-1.5">
            <CloudOff className="h-3.5 w-3.5 shrink-0" />
            <span>
              {syncTrForLocale(locale, `conn.${status.connection}`)} ·{' '}
              {syncTrForLocale(locale, 'result.offlineBlock')}
            </span>
          </div>
          {onReconnect && (
            <button
              type="button"
              onClick={onReconnect}
              className="cursor-pointer rounded-md border border-amber-600/30 bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated"
            >
              {status.connection === 'expired'
                ? syncTrForLocale(locale, 'toolbar.relogin')
                : syncTrForLocale(locale, 'toolbar.reconnect')}
            </button>
          )}
        </div>
      )}

      {status.scheduled && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-800 dark:text-emerald-200 sm:px-5">
          <div className="flex items-center gap-1.5">
            <Timer className="h-3.5 w-3.5 shrink-0" />
            <span>
              {syncTrForLocale(locale, 'toolbar.scheduledHint')}
              {status.intervalMinutes > 0
                ? ` · ${syncTrForLocale(locale, 'toolbar.interval', status.intervalMinutes)}`
                : ''}
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancelSchedule}
            className="cursor-pointer rounded-md border border-emerald-600/30 bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated disabled:opacity-50"
          >
            {syncTrForLocale(locale, 'toolbar.cancelSchedule')}
          </button>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/25 bg-rose-500/10 px-4 py-2 text-[12px] text-rose-800 dark:text-rose-200 sm:px-5"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{errorMessage}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {errorNeedsReconnect && onReconnect && (
              <button
                type="button"
                onClick={onReconnect}
                className="cursor-pointer rounded-md border border-rose-500/30 bg-surface px-2 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated"
              >
                {syncTrForLocale(locale, 'toolbar.reconnect')}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onRefresh}
              className="cursor-pointer rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated disabled:opacity-50"
            >
              {syncTrForLocale(locale, 'diff.refresh')}
            </button>
          </div>
        </div>
      )}

      {previewStale && !errorMessage && (
        <div
          role="alert"
          data-testid="paper-sync-stale-alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12px] text-amber-800 dark:text-amber-200 sm:px-5"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{syncTrForLocale(locale, 'diff.staleFrozen')}</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onRefresh}
            className="shrink-0 cursor-pointer rounded-md border border-amber-600/30 bg-surface px-2 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated disabled:opacity-50"
          >
            {syncTrForLocale(locale, 'diff.refresh')}
          </button>
        </div>
      )}

      {resultSummary && (
        <div
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-[12px] sm:px-5 ${
            resultSummary.unverifiedCount > 0
              ? 'border-amber-500/25 bg-amber-500/10 text-amber-900 dark:text-amber-200'
              : 'border-rose-500/25 bg-rose-500/10 text-rose-800 dark:text-rose-200'
          }`}
        >
          <span>
            {resultSummary.unverifiedCount > 0
              ? syncTrForLocale(
                  locale,
                  'result.unverifiedError',
                  resultSummary.okCount,
                  resultSummary.unverifiedCount,
                  resultSummary.failCount,
                )
              : syncTrForLocale(
                  locale,
                  'result.partialError',
                  resultSummary.okCount,
                  resultSummary.failCount,
                )}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={onRefresh}
            className="cursor-pointer rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated"
          >
            {syncTrForLocale(locale, 'diff.refresh')}
          </button>
        </div>
      )}

      {hasRestrictedScopeFile && (
        <div
          data-testid="paper-sync-safe-scope-hint"
          className="flex items-start gap-1.5 border-b border-hairline bg-rail/60 px-4 py-1.5 text-[11.5px] text-secondary sm:px-5"
        >
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
          <span>{syncTrForLocale(locale, 'diff.safeScopeHint')}</span>
        </div>
      )}

      {/* Main Content */}
      <div className="min-h-0 flex-1 overflow-auto">
        {loading && !preview ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-[13px] text-muted">
            <Loader2 className="h-5 w-5 animate-spin text-emerald-600 dark:text-emerald-400" />
            <span>{syncTrForLocale(locale, 'diff.loading')}</span>
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-center text-[13px] text-secondary">
            <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            <span>{syncTrForLocale(locale, 'diff.empty')}</span>
          </div>
        ) : (
          <div
            className={
              multiFile
                ? 'grid min-h-[280px] grid-cols-1 divide-y divide-hairline sm:grid-cols-[220px_minmax(0,1fr)] sm:divide-x sm:divide-y-0'
                : 'p-4 sm:p-5'
            }
          >
            {/* Multi-file sidebar */}
            {multiFile && (
              <div className="flex flex-col bg-rail/50">
                <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2 text-[11px] text-muted">
                  <span>
                    {syncTrForLocale(locale, 'diff.selectedCount', selectedList.length, files.length)}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectSafeFiles}
                      className="cursor-pointer font-medium text-secondary hover:text-primary"
                    >
                      {syncTrForLocale(locale, 'diff.selectSafe')}
                    </button>
                    <button
                      type="button"
                      onClick={clearAllFiles}
                      className="cursor-pointer font-medium text-secondary hover:text-primary"
                    >
                      {syncTrForLocale(locale, 'diff.clearAll')}
                    </button>
                  </div>
                </div>
                <div className="max-h-44 overflow-auto p-1.5 sm:max-h-[54vh]">
                  {files.map((file) => {
                    const isSelected = selectedPaths.has(file.path);
                    const isActive = activeFile?.path === file.path;
                    const stat = fileStats.get(file.path);
                    const res = resultByPath.get(file.path);
                    const isUnknown = file.kind === 'unknown';
                    const needsAction =
                      isSelected &&
                      ((file.kind === 'conflict' && !resolvedConflicts.has(file.path)) ||
                        (requiresMergedReview(file.kind) && !confirmedMergedPaths.has(file.path)) ||
                        (requiresExplicitConfirm(file) && !confirmedRiskPaths.has(file.path)));

                    return (
                      <div
                        key={file.path}
                        className={`mb-0.5 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] transition-colors ${
                          isActive
                            ? 'bg-emerald-500/12 text-primary'
                            : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={isUnknown}
                          onChange={() => toggleSelect(file)}
                          aria-label={file.path}
                          className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-emerald-700 disabled:cursor-not-allowed disabled:opacity-40 dark:accent-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setActivePath(file.path)}
                          title={file.path}
                          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 text-left"
                        >
                          <span className="w-full truncate font-mono-code text-[11.5px] font-medium text-primary">
                            {file.path}
                          </span>
                          <span className="flex w-full items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-px text-[10px] font-medium ${kindBadgeStyle(file.kind)}`}
                            >
                              {syncTrForLocale(locale, `kind.${file.kind}`)}
                            </span>
                            {stat && (stat.added > 0 || stat.removed > 0) && (
                              <span className="font-mono-code text-[10px] tabular-nums text-muted">
                                {stat.added > 0 ? `+${stat.added}` : ''}
                                {stat.added > 0 && stat.removed > 0 ? ' ' : ''}
                                {stat.removed > 0 ? `-${stat.removed}` : ''}
                              </span>
                            )}
                            {needsAction && (
                              <AlertTriangle className="ml-auto h-3 w-3 shrink-0 text-amber-500" />
                            )}
                            {res &&
                              (res.ok ? (
                                <CheckCircle2 className="ml-auto h-3 w-3 shrink-0 text-emerald-500" />
                              ) : res.unverified ? (
                                <HelpCircle className="ml-auto h-3 w-3 shrink-0 text-amber-500" />
                              ) : (
                                <XCircle className="ml-auto h-3 w-3 shrink-0 text-rose-500" />
                              ))}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Active file detail */}
            {activeFile && (
              <div className={multiFile ? 'min-w-0 p-4' : 'min-w-0'}>
                {/* Active file header */}
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {!multiFile && (
                      <input
                        type="checkbox"
                        checked={selectedPaths.has(activeFile.path)}
                        disabled={activeFile.kind === 'unknown'}
                        onChange={() => toggleSelect(activeFile)}
                        aria-label={activeFile.path}
                        className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-emerald-700 disabled:cursor-not-allowed disabled:opacity-40 dark:accent-emerald-500"
                      />
                    )}
                    <span className="truncate font-mono-code text-[12.5px] font-semibold text-primary">
                      {activeFile.path}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${kindBadgeStyle(activeFile.kind)}`}
                    >
                      {syncTrForLocale(locale, `kind.${activeFile.kind}`)}
                    </span>
                  </div>
                  {resultByPath.has(activeFile.path) && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        resultByPath.get(activeFile.path)?.ok
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          : resultByPath.get(activeFile.path)?.unverified
                            ? 'bg-amber-500/14 text-amber-800 dark:text-amber-300'
                            : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {resultByPath.get(activeFile.path)?.ok ? (
                        <>
                          <Check className="h-3 w-3" />
                          {syncTrForLocale(locale, 'result.ok')}
                        </>
                      ) : resultByPath.get(activeFile.path)?.unverified ? (
                        <>
                          <HelpCircle className="h-3 w-3" />
                          {resultByPath.get(activeFile.path)?.error ??
                            syncTrForLocale(locale, 'result.unverified')}
                        </>
                      ) : (
                        <>
                          <XCircle className="h-3 w-3" />
                          {resultByPath.get(activeFile.path)?.error ??
                            syncTrForLocale(locale, 'result.failed')}
                        </>
                      )}
                    </span>
                  )}
                </div>

                {/* Rename explicit confirmation banner when rename is detected on text/conflict/merged files */}
                {activeIsRenamed &&
                  activeFile.kind !== 'binary' &&
                  activeFile.kind !== 'deleted' &&
                  activeFile.kind !== 'unknown' && (
                    <div className="mb-3 space-y-2 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <div className="min-w-0 text-[12px]">
                          <div className="font-medium text-primary">
                            {syncTrForLocale(locale, 'rename.title')}
                          </div>
                          {activeFile.reason && (
                            <p className="mt-0.5 text-[11.5px] text-secondary">{activeFile.reason}</p>
                          )}
                        </div>
                      </div>
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-amber-500/25 bg-surface px-3 py-1.5 text-[12px] text-primary">
                        <input
                          type="checkbox"
                          checked={confirmedRiskPaths.has(activeFile.path)}
                          onChange={(e) => toggleRiskConfirm(activeFile.path, e.target.checked)}
                          className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-amber-600"
                        />
                        <span>{syncTrForLocale(locale, 'rename.confirm')}</span>
                      </label>
                    </div>
                  )}

                {/* Kind-specific body */}
                {activeFile.kind === 'conflict' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-900 dark:text-amber-200">
                      <span>{syncTrForLocale(locale, 'conflict.banner')}</span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                          resolvedConflicts.has(activeFile.path)
                            ? 'bg-emerald-500/18 text-emerald-800 dark:text-emerald-200'
                            : 'bg-amber-500/20 text-amber-900 dark:text-amber-200'
                        }`}
                      >
                        {resolvedConflicts.has(activeFile.path)
                          ? syncTrForLocale(locale, 'conflict.resolved')
                          : syncTrForLocale(locale, 'conflict.unresolved')}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      <DiffPatchView
                        before={activeFile.base ?? ''}
                        after={activeFile.remote ?? ''}
                        locale={locale}
                        label={syncTrForLocale(locale, 'diff.baseToRemote')}
                        maxHeightClass="max-h-[22vh]"
                      />
                      <DiffPatchView
                        before={activeFile.base ?? ''}
                        after={activeFile.local ?? ''}
                        locale={locale}
                        label={syncTrForLocale(locale, 'diff.baseToLocal')}
                        maxHeightClass="max-h-[22vh]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateConflictText(activeFile, activeFile.local ?? '')}
                        className="cursor-pointer rounded-lg border border-hairline bg-canvas px-2.5 py-1 text-[11.5px] font-medium text-primary hover:bg-elevated"
                      >
                        {syncTrForLocale(locale, 'conflict.useLocal')}
                      </button>
                      <button
                        type="button"
                        onClick={() => updateConflictText(activeFile, activeFile.remote ?? '')}
                        className="cursor-pointer rounded-lg border border-hairline bg-canvas px-2.5 py-1 text-[11.5px] font-medium text-primary hover:bg-elevated"
                      >
                        {syncTrForLocale(locale, 'conflict.useRemote')}
                      </button>
                      {activeFile.merged !== undefined && (
                        <button
                          type="button"
                          onClick={() => updateConflictText(activeFile, activeFile.merged ?? '')}
                          className="cursor-pointer rounded-lg border border-hairline bg-canvas px-2.5 py-1 text-[11.5px] font-medium text-primary hover:bg-elevated"
                        >
                          {syncTrForLocale(locale, 'conflict.useMerged')}
                        </button>
                      )}
                      {!resolvedConflicts.has(activeFile.path) && (
                        <button
                          type="button"
                          onClick={() =>
                            updateConflictText(
                              activeFile,
                              resolutions[activeFile.path] ??
                                activeFile.merged ??
                                activeFile.local ??
                                '',
                              true,
                            )
                          }
                          className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-700/12 px-2.5 py-1 text-[11.5px] font-medium text-emerald-800 hover:bg-emerald-700/20 dark:bg-emerald-400/15 dark:text-emerald-200"
                        >
                          <Check className="h-3 w-3" />
                          {syncTrForLocale(locale, 'conflict.markResolved')}
                        </button>
                      )}
                    </div>

                    <label className="block">
                      <span className="mb-1 block text-[11.5px] font-medium text-secondary">
                        {syncTrForLocale(locale, 'conflict.editorLabel')}
                      </span>
                      <textarea
                        value={resolutions[activeFile.path] ?? ''}
                        onChange={(e) => updateConflictText(activeFile, e.target.value, true)}
                        rows={7}
                        spellCheck={false}
                        className="w-full resize-y rounded-lg border border-hairline bg-canvas p-2.5 font-mono-code text-[12px] leading-[1.6] text-primary outline-none focus:border-emerald-600 dark:focus:border-emerald-400"
                      />
                    </label>
                  </div>
                )}

                {activeFile.kind === 'binary' && (
                  <div className="space-y-3 rounded-xl border border-hairline bg-canvas p-4">
                    <div className="flex items-start gap-2.5">
                      <FileWarning className="mt-0.5 h-4 w-4 shrink-0 text-purple-600 dark:text-purple-400" />
                      <div className="min-w-0 text-[12.5px]">
                        <div className="font-medium text-primary">
                          {syncTrForLocale(locale, 'binary.title')}
                        </div>
                        {activeFile.reason && (
                          <p className="mt-1 text-[12px] text-secondary">{activeFile.reason}</p>
                        )}
                      </div>
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-[12px] text-primary">
                      <input
                        type="checkbox"
                        checked={confirmedRiskPaths.has(activeFile.path)}
                        onChange={(e) => toggleRiskConfirm(activeFile.path, e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-emerald-700 dark:accent-emerald-500"
                      />
                      <span>{syncTrForLocale(locale, 'binary.confirm')}</span>
                    </label>
                  </div>
                )}

                {activeFile.kind === 'deleted' && (
                  <div className="space-y-3">
                    <div className="space-y-2.5 rounded-xl border border-rose-500/25 bg-rose-500/8 p-3.5">
                      <div className="flex items-start gap-2">
                        <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                        <div className="min-w-0 text-[12.5px]">
                          <div className="font-medium text-primary">
                            {syncTrForLocale(locale, 'deleted.title')}
                          </div>
                          {activeFile.reason && (
                            <p className="mt-0.5 text-[12px] text-secondary">{activeFile.reason}</p>
                          )}
                        </div>
                      </div>
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-rose-500/25 bg-surface px-3 py-2 text-[12px] text-primary">
                        <input
                          type="checkbox"
                          checked={confirmedRiskPaths.has(activeFile.path)}
                          onChange={(e) => toggleRiskConfirm(activeFile.path, e.target.checked)}
                          className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-rose-600"
                        />
                        <span>{syncTrForLocale(locale, 'deleted.confirm')}</span>
                      </label>
                    </div>
                    {(activeFile.remote ?? activeFile.base) && (
                      <DiffPatchView
                        before={activeFile.remote ?? activeFile.base ?? ''}
                        after=""
                        locale={locale}
                        maxHeightClass="max-h-[26vh]"
                      />
                    )}
                  </div>
                )}

                {activeFile.kind === 'unknown' && (
                  <div className="space-y-2 rounded-xl border border-rose-500/25 bg-rose-500/8 p-4">
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      <div className="min-w-0 text-[12.5px]">
                        <div className="font-medium text-primary">
                          {syncTrForLocale(locale, 'unknown.title')}
                        </div>
                        <p className="mt-1 text-[12px] text-secondary">
                          {activeFile.reason ?? syncTrForLocale(locale, 'unknown.note')}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {activeFile.kind === 'merged' && (
                  <div className="space-y-2.5">
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-sky-500/25 bg-sky-500/8 px-3 py-2 text-[12px] text-primary">
                      <input
                        type="checkbox"
                        checked={confirmedMergedPaths.has(activeFile.path)}
                        onChange={(e) => toggleMergedConfirm(activeFile, e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-emerald-700 dark:accent-emerald-500"
                      />
                      <span>{syncTrForLocale(locale, 'merged.confirm')}</span>
                    </label>
                    {activeFile.base !== undefined && (
                      <div className="inline-flex rounded-lg border border-hairline bg-rail p-0.5 text-[11.5px]">
                        {(
                          [
                            ['merged', 'diff.mergedResult'],
                            ['local', 'diff.baseToLocal'],
                            ['remote', 'diff.baseToRemote'],
                          ] as const
                        ).map(([tab, key]) => (
                          <button
                            key={tab}
                            type="button"
                            onClick={() => setMergedSubTab(tab)}
                            className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                              mergedSubTab === tab
                                ? 'bg-surface text-primary shadow-2xs'
                                : 'text-secondary hover:text-primary'
                            }`}
                          >
                            {syncTrForLocale(locale, key)}
                          </button>
                        ))}
                      </div>
                    )}
                    <DiffPatchView
                      before={
                        mergedSubTab === 'merged'
                          ? activeFile.remote ?? activeFile.base ?? ''
                          : activeFile.base ?? ''
                      }
                      after={
                        mergedSubTab === 'merged'
                          ? activeFile.merged ?? activeFile.local ?? ''
                          : mergedSubTab === 'local'
                            ? activeFile.local ?? ''
                            : activeFile.remote ?? ''
                      }
                      locale={locale}
                      label={
                        mergedSubTab === 'merged'
                          ? syncTrForLocale(locale, 'diff.mergedResult')
                          : mergedSubTab === 'local'
                            ? syncTrForLocale(locale, 'diff.baseToLocal')
                            : syncTrForLocale(locale, 'diff.baseToRemote')
                      }
                    />
                  </div>
                )}

                {activeFile.kind === 'remote' && (
                  <div className="space-y-2.5">
                    <div className="rounded-lg border border-hairline bg-elevated/50 px-3 py-2 text-[12px] text-secondary">
                      {syncTrForLocale(locale, 'diff.remoteOnlyNote')}
                    </div>
                    <DiffPatchView
                      before={activeFile.base ?? activeFile.local ?? ''}
                      after={activeFile.remote ?? ''}
                      locale={locale}
                      label={syncTrForLocale(locale, 'diff.baseToRemote')}
                    />
                  </div>
                )}

                {(activeFile.kind === 'local' || activeFile.kind === 'new') && (
                  <DiffPatchView
                    before={activeFile.kind === 'new' ? '' : activeFile.remote ?? activeFile.base ?? ''}
                    after={activeFile.local ?? ''}
                    locale={locale}
                    label={
                      activeFile.kind === 'new'
                        ? syncTrForLocale(locale, 'diff.newFile')
                        : syncTrForLocale(locale, 'diff.remoteToLocal')
                    }
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-3 sm:px-5">
        <div className="min-w-0 text-[11.5px] text-muted">
          {workspaceDirty ? (
            <span className="text-amber-700 dark:text-amber-300">
              {syncTrForLocale(locale, 'diff.dirtyBlock')}
            </span>
          ) : previewStale ? (
            <span className="text-amber-700 dark:text-amber-300">
              {syncTrForLocale(locale, 'diff.staleFrozen')}
            </span>
          ) : unresolvedConflictCount > 0 ? (
            <span className="text-amber-700 dark:text-amber-300">
              {syncTrForLocale(locale, 'conflict.gateHint', unresolvedConflictCount)}
            </span>
          ) : unconfirmedMergedCount > 0 ? (
            <span className="text-amber-700 dark:text-amber-300">
              {syncTrForLocale(locale, 'merged.gateHint', unconfirmedMergedCount)}
            </span>
          ) : unconfirmedRiskCount > 0 ? (
            <span className="text-amber-700 dark:text-amber-300">
              {syncTrForLocale(locale, 'risk.gateHint', unconfirmedRiskCount)}
            </span>
          ) : files.length > 0 ? (
            <span>
              {syncTrForLocale(locale, 'diff.selectedCount', selectedList.length, files.length)}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="cursor-pointer rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:cursor-default disabled:opacity-50"
          >
            {files.length === 0
              ? syncTrForLocale(locale, 'diff.close')
              : syncTrForLocale(locale, 'diff.cancel')}
          </button>

          {files.length > 0 && scheduleAllowed && (
            <button
              type="button"
              disabled={!canSchedule}
              title={
                selectedList.length > 0 && !schedulableSelection
                  ? syncTrForLocale(locale, 'diff.scheduleScopeHint')
                  : undefined
              }
              onClick={() => submitPublish(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-[12.5px] font-medium text-primary transition-colors hover:bg-elevated disabled:cursor-default disabled:opacity-45"
            >
              {scheduling ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Timer className="h-3.5 w-3.5 text-secondary" />
              )}
              <span>
                {scheduling
                  ? syncTrForLocale(locale, 'diff.scheduling')
                  : syncTrForLocale(locale, 'diff.scheduleNext')}
              </span>
            </button>
          )}

          {files.length > 0 && (
            <button
              type="button"
              disabled={!canPublish}
              onClick={() => submitPublish(false)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-emerald-800 disabled:cursor-default disabled:opacity-45 dark:bg-emerald-600 dark:hover:bg-emerald-500"
            >
              {publishing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowUpFromLine className="h-3.5 w-3.5" />
              )}
              <span>
                {publishing
                  ? syncTrForLocale(locale, 'diff.publishing')
                  : hasSelectedConflict
                    ? syncTrForLocale(locale, 'diff.publishMerged')
                    : syncTrForLocale(locale, 'diff.confirmSync')}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export const SyncDiffModal: React.FC<SyncDiffModalProps> = ({ portal = true, ...props }) => {
  const overlay = (
    <div
      onKeyDown={(e) => {
        e.stopPropagation();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !props.publishing && !props.scheduling) {
          props.onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-xs sm:p-4"
    >
      <SyncDiffModalContent {...props} />
    </div>
  );

  if (portal && typeof document !== 'undefined') {
    return createPortal(overlay, document.body);
  }
  return overlay;
};
