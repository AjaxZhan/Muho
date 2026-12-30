import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  HelpCircle,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
  XCircle,
} from 'lucide-react';
import type { Locale } from '../../i18n';
import { DiffPatchView } from './DiffPatchView';
import { formatSyncTimestamp, syncTrForLocale } from './syncI18n';
import type { OverleafHistoryEntry, OverleafPublishFileResult } from './syncTypes';

function historyLabel(source: string, locale: Locale) {
  const labels: Record<string, [string, string]> = {
    publish: ['同步到 Overleaf', 'Published to Overleaf'],
    local: ['本地编辑', 'Local edit'],
    pull: ['拉取远端修改', 'Pulled from Overleaf'],
    restore: ['恢复草稿', 'Restored draft'],
  };
  return Object.hasOwn(labels, source) ? labels[source]?.[locale === 'en' ? 1 : 0] : source;
}

export interface SyncHistoryModalContentProps {
  locale: Locale;
  entries: OverleafHistoryEntry[];
  loading: boolean;
  restoringId: string | null;
  workspaceDirty?: boolean;
  errorMessage: string | null;
  restoreResults?: OverleafPublishFileResult[] | null;
  onRefresh: () => void;
  onRestore: (id: string) => void;
  onClose: () => void;
}

export interface SyncHistoryModalProps extends SyncHistoryModalContentProps {
  portal?: boolean;
}

export const SyncHistoryModalContent: React.FC<SyncHistoryModalContentProps> = ({
  locale,
  entries,
  loading,
  restoringId,
  workspaceDirty = false,
  errorMessage,
  restoreResults = null,
  onRefresh,
  onRestore,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<string>(() => entries[0]?.id ?? '');
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);

  useEffect(() => {
    if (!entries.some((e) => e.id === selectedId)) {
      setSelectedId(entries[0]?.id ?? '');
      setSelectedFileIndex(0);
    }
  }, [entries, selectedId]);

  useEffect(() => {
    setSelectedFileIndex(0);
  }, [selectedId]);

  const busy = loading || restoringId !== null;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && restoringId === null) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [restoringId, onClose]);

  const activeEntry = entries.find((e) => e.id === selectedId) ?? entries[0] ?? null;
  const activeFile = activeEntry?.files[selectedFileIndex] ?? activeEntry?.files[0] ?? null;
  const isRestoring = activeEntry !== null && restoringId === activeEntry.id;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={syncTrForLocale(locale, 'history.title')}
      data-testid="paper-sync-history-modal"
      className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
          <h2 className="text-[14.5px] font-semibold text-primary">
            {syncTrForLocale(locale, 'history.title')}
          </h2>
        </div>
        <div className="flex items-center gap-1">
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
            disabled={restoringId !== null}
            onClick={onClose}
            title={syncTrForLocale(locale, 'diff.close')}
            aria-label={syncTrForLocale(locale, 'diff.close')}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:cursor-default disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Unsaved editor warning */}
      {workspaceDirty && (
        <div
          role="alert"
          data-testid="paper-history-dirty-alert"
          className="flex items-center gap-1.5 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12px] text-amber-800 dark:text-amber-200 sm:px-5"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{syncTrForLocale(locale, 'history.dirtyBlock')}</span>
        </div>
      )}

      {/* Error alert */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-rose-500/25 bg-rose-500/10 px-4 py-2 text-[12px] text-rose-800 dark:text-rose-200 sm:px-5"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{errorMessage}</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onRefresh}
            className="shrink-0 cursor-pointer rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11.5px] font-medium text-primary hover:bg-elevated"
          >
            {syncTrForLocale(locale, 'diff.refresh')}
          </button>
        </div>
      )}

      {/* Per-file restore results when partial failure or missing receipts occur */}
      {restoreResults && restoreResults.length > 0 && (
        <div
          data-testid="paper-history-restore-results"
          className="flex flex-wrap gap-1.5 border-b border-hairline bg-rail/50 px-4 py-2 text-[11.5px] sm:px-5"
        >
          {restoreResults.map((item) => (
            <span
              key={item.path}
              className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 font-mono-code ${
                item.ok
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : item.unverified
                    ? 'bg-amber-500/14 text-amber-800 dark:text-amber-300'
                    : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
              }`}
            >
              {item.ok ? (
                <Check className="h-3 w-3 shrink-0" />
              ) : item.unverified ? (
                <HelpCircle className="h-3 w-3 shrink-0" />
              ) : (
                <XCircle className="h-3 w-3 shrink-0" />
              )}
              <span className="truncate">{item.path}</span>
              {!item.ok && item.error && (
                <span className="font-sans text-[10.5px] opacity-90">· {item.error}</span>
              )}
            </span>
          ))}
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-auto">
        {loading && entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-[13px] text-muted">
            <Loader2 className="h-5 w-5 animate-spin text-emerald-600 dark:text-emerald-400" />
            <span>{syncTrForLocale(locale, 'history.loading')}</span>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-[13px] text-muted">
            <History className="h-6 w-6 opacity-50" />
            <span>{syncTrForLocale(locale, 'history.empty')}</span>
          </div>
        ) : (
          <div className="grid min-h-[300px] grid-cols-1 divide-y divide-hairline sm:grid-cols-[220px_minmax(0,1fr)] sm:divide-x sm:divide-y-0">
            {/* Timeline */}
            <div className="max-h-48 overflow-auto bg-rail/50 p-2 sm:max-h-[58vh]">
              {entries.map((entry) => {
                const isSelected = activeEntry?.id === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedId(entry.id)}
                    className={`mb-1 flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      isSelected
                        ? 'border-emerald-600/25 bg-emerald-500/12 text-emerald-900 dark:border-emerald-400/25 dark:text-emerald-100'
                        : 'border-transparent text-secondary hover:bg-elevated/70 hover:text-primary'
                    }`}
                  >
                    <span className="font-mono-code text-[10.5px] tabular-nums text-muted">
                      {formatSyncTimestamp(entry.at, locale)}
                    </span>
                    <span className="w-full truncate text-[12.5px] font-medium text-primary">
                      {historyLabel(entry.source, locale)}
                    </span>
                    <span className="text-[11px] text-muted">
                      {syncTrForLocale(locale, 'history.filesCount', entry.files.length)}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Selected entry detail */}
            {activeEntry && (
              <div className="flex min-w-0 flex-col gap-3 p-4">
                {activeEntry.files.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeEntry.files.map((file, idx) => (
                      <button
                        key={`${file.path}-${idx}`}
                        type="button"
                        onClick={() => setSelectedFileIndex(idx)}
                        className={`max-w-full cursor-pointer truncate rounded-md border px-2 py-0.5 font-mono-code text-[11.5px] transition-colors ${
                          idx === selectedFileIndex
                            ? 'border-emerald-600/35 bg-emerald-500/12 text-primary'
                            : 'border-hairline bg-canvas text-secondary hover:bg-elevated'
                        }`}
                      >
                        {file.path}
                      </button>
                    ))}
                  </div>
                )}

                {activeFile ? (
                  <DiffPatchView
                    before={activeFile.before ?? ''}
                    after={activeFile.after ?? ''}
                    locale={locale}
                    label={activeFile.path}
                    maxHeightClass="max-h-[38vh]"
                  />
                ) : (
                  <div className="rounded-lg border border-hairline bg-canvas px-3 py-6 text-center text-[12.5px] text-muted">
                    {syncTrForLocale(locale, 'history.noFileDiff')}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={restoringId !== null || workspaceDirty}
                    onClick={() => onRestore(activeEntry.id)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-[12px] font-medium text-primary transition-colors hover:bg-elevated disabled:cursor-default disabled:opacity-50"
                  >
                    {isRestoring ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5 text-secondary" />
                    )}
                    <span>
                      {isRestoring
                        ? syncTrForLocale(locale, 'history.restoring')
                        : syncTrForLocale(locale, 'history.restore')}
                    </span>
                  </button>
                  <span className="text-[11px] text-muted">
                    {syncTrForLocale(locale, 'history.restoreHint')}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end border-t border-hairline px-4 py-3 sm:px-5">
        <button
          type="button"
          disabled={restoringId !== null}
          onClick={onClose}
          className="cursor-pointer rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:opacity-50"
        >
          {syncTrForLocale(locale, 'diff.close')}
        </button>
      </div>
    </div>
  );
};

export const SyncHistoryModal: React.FC<SyncHistoryModalProps> = ({ portal = true, ...props }) => {
  const overlay = (
    <div
      onKeyDown={(e) => {
        e.stopPropagation();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && props.restoringId === null) {
          props.onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-xs sm:p-4"
    >
      <SyncHistoryModalContent {...props} />
    </div>
  );

  if (portal && typeof document !== 'undefined') {
    return createPortal(overlay, document.body);
  }
  return overlay;
};
