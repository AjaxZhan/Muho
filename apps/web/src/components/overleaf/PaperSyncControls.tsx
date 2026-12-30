import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUpFromLine,
  Cloud,
  CloudOff,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  Timer,
} from 'lucide-react';
import { getLocale, useLanguage } from '../../i18n';
import {
  cancelOverleafSchedule,
  dismissOverleafPrompt,
  dispatchPaperChanged,
  fetchOverleafHistory,
  fetchOverleafSyncStatus,
  previewOverleafSync,
  publishOverleafSync,
  restoreOverleafHistory,
} from './syncApi';
import { deleteConflictDraftsForPath } from './syncDraftStore';
import { formatSyncTimestamp, syncTrForLocale } from './syncI18n';
import { SyncDiffModal } from './SyncDiffModal';
import { SyncHistoryModal } from './SyncHistoryModal';
import { SyncPromptBar } from './SyncPromptBar';
import {
  getPromptKey,
  OverleafApiError,
  reconcileFileResults,
  type OverleafConnectionState,
  type OverleafHistoryEntry,
  type OverleafPublishFileResult,
  type OverleafSyncPreview,
  type OverleafSyncStatus,
} from './syncTypes';

export interface PaperSyncControlsProps {
  missionId: string;
  nodeId: string;
  generation: string;
  visible: boolean;
  onReconnect?: () => void;
}

const POLL_INTERVAL_MS = 15_000;
const RESUME_DEBOUNCE_MS = 1_200;

const DEFAULT_STATUS: OverleafSyncStatus = {
  pending: false,
  changed: 0,
  connection: 'ready',
  scheduled: false,
  autoSync: false,
  intervalMinutes: 0,
};

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function isReconnectErrorKind(kind: string): boolean {
  const lower = kind.toLowerCase();
  return (
    lower === 'offline' ||
    lower === 'expired' ||
    lower === 'auth_expired' ||
    lower === 'unauthorized' ||
    lower === 'unauthenticated' ||
    lower === 'unknown'
  );
}

function connectionDotClass(connection: OverleafConnectionState, scheduled: boolean): string {
  if (connection === 'expired') return 'bg-rose-500';
  if (connection === 'offline' || connection === 'unknown') return 'bg-amber-500';
  if (scheduled) return 'bg-sky-500';
  return 'bg-emerald-500';
}

function connectionIconClass(connection: OverleafConnectionState): string {
  if (connection === 'expired') return 'text-rose-600 dark:text-rose-400';
  if (connection === 'offline' || connection === 'unknown') return 'text-amber-600 dark:text-amber-400';
  return 'text-emerald-700 dark:text-emerald-400';
}

function readWorkspaceDirtyAttr(anchor: HTMLElement | null): boolean {
  const workspaceEl = anchor?.closest<HTMLElement>('[data-testid="muho-paper-workspace"]') ?? null;
  return workspaceEl?.getAttribute('data-dirty') === 'true';
}

export const PaperSyncControls: React.FC<PaperSyncControlsProps> = ({
  missionId,
  nodeId,
  generation,
  visible,
  onReconnect,
}) => {
  // Subscribe to Muho's global locale store while resolving copy via getLocale().
  useLanguage();
  const locale = getLocale();

  const rootRef = useRef<HTMLDivElement>(null);
  const statusBtnRef = useRef<HTMLButtonElement>(null);
  const statusAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);
  const lastStatusFetchRef = useRef<number>(0);

  const mountedRef = useRef(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const contextKey = `${missionId}\0${generation}`;
  const contextKeyRef = useRef(contextKey);
  contextKeyRef.current = contextKey;

  const [status, setStatus] = useState<OverleafSyncStatus>(DEFAULT_STATUS);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);

  const [dismissedPromptKey, setDismissedPromptKey] = useState<string | null>(null);
  const [dismissingPrompt, setDismissingPrompt] = useState(false);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; right: number } | null>(null);

  const [modal, setModal] = useState<'diff' | 'history' | null>(null);
  const [preview, setPreview] = useState<OverleafSyncPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewStale, setPreviewStale] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [cancellingSchedule, setCancellingSchedule] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffErrorNeedsReconnect, setDiffErrorNeedsReconnect] = useState(false);
  const [publishResults, setPublishResults] = useState<OverleafPublishFileResult[] | null>(null);

  const [historyEntries, setHistoryEntries] = useState<OverleafHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [restoreResults, setRestoreResults] = useState<OverleafPublishFileResult[] | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      statusAbortRef.current?.abort();
      previewAbortRef.current?.abort();
      historyAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!toast || typeof window === 'undefined') return;
    const timer = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Observe editor unsaved state via outer [data-testid="muho-paper-workspace"] data-dirty="true"
  useEffect(() => {
    if (typeof window === 'undefined' || typeof MutationObserver === 'undefined') return;
    const workspaceEl =
      rootRef.current?.closest<HTMLElement>('[data-testid="muho-paper-workspace"]') ?? null;
    if (!workspaceEl) {
      setWorkspaceDirty(false);
      return;
    }
    const syncDirty = () => {
      setWorkspaceDirty(workspaceEl.getAttribute('data-dirty') === 'true');
    };
    syncDirty();
    const observer = new MutationObserver(syncDirty);
    observer.observe(workspaceEl, { attributes: true, attributeFilter: ['data-dirty'] });
    return () => observer.disconnect();
  }, [missionId, generation, visible]);

  // Reset state cleanly when target mission or binding generation changes
  useEffect(() => {
    statusAbortRef.current?.abort();
    previewAbortRef.current?.abort();
    historyAbortRef.current?.abort();
    setStatus(DEFAULT_STATUS);
    setStatusLoaded(false);
    setDismissedPromptKey(null);
    setPopoverOpen(false);
    setModal(null);
    setPreview(null);
    setPreviewLoading(false);
    setPreviewStale(false);
    setPublishResults(null);
    setDiffError(null);
    setDiffErrorNeedsReconnect(false);
    setHistoryEntries([]);
    setHistoryError(null);
    setRestoreResults(null);
    lastStatusFetchRef.current = 0;
  }, [missionId, generation]);

  // Abort transient in-flight fetches & close popovers when tab is hidden; preserve conflict drafts
  useEffect(() => {
    if (!visible) {
      setPopoverOpen(false);
      statusAbortRef.current?.abort();
      if (previewAbortRef.current) {
        previewAbortRef.current.abort();
        previewAbortRef.current = null;
        setPreviewLoading(false);
        setPreviewStale((prevStale) => prevStale || preview !== null);
      }
      if (historyAbortRef.current) {
        historyAbortRef.current.abort();
        historyAbortRef.current = null;
        setHistoryLoading(false);
      }
    }
  }, [visible, preview]);

  // If a modal was opened right before hiding (before its initial fetch finished), reload on return
  const reloadModalOnShowRef = useRef({
    modal,
    preview,
    previewLoading,
    diffError,
    historyEntriesLength: historyEntries.length,
    historyLoading,
    historyError,
  });
  reloadModalOnShowRef.current = {
    modal,
    preview,
    previewLoading,
    diffError,
    historyEntriesLength: historyEntries.length,
    historyLoading,
    historyError,
  };

  const refreshStatus = useCallback(
    async (force = false) => {
      if (!missionId || !generation) return;
      const now = Date.now();
      if (!force && now - lastStatusFetchRef.current < RESUME_DEBOUNCE_MS) {
        return;
      }
      lastStatusFetchRef.current = now;

      const reqContext = `${missionId}\0${generation}`;
      statusAbortRef.current?.abort();
      const controller = new AbortController();
      statusAbortRef.current = controller;
      setStatusLoading(true);
      try {
        const next = await fetchOverleafSyncStatus(missionId, generation, controller.signal);
        if (controller.signal.aborted || !mountedRef.current || contextKeyRef.current !== reqContext) {
          return;
        }
        setStatus(next);
        setStatusLoaded(true);
        if (!next.pending) {
          setDismissedPromptKey(null);
        }
      } catch (err) {
        if (isAbortError(err) || !mountedRef.current || contextKeyRef.current !== reqContext) return;
        if (err instanceof OverleafApiError) {
          if (err.kind === 'expired' || err.kind === 'auth_expired') {
            setStatus((prev) => ({ ...prev, connection: 'expired' }));
          } else if (err.kind === 'offline') {
            setStatus((prev) => ({ ...prev, connection: 'offline' }));
          }
        }
      } finally {
        if (statusAbortRef.current === controller) {
          setStatusLoading(false);
        }
      }
    },
    [missionId, generation],
  );

  // Poll and refresh on page visibility / window focus / network recovery while visible
  useEffect(() => {
    if (!visible || !missionId || !generation || typeof window === 'undefined') {
      return;
    }

    void refreshStatus(true);

    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshStatus(true);
    }, POLL_INTERVAL_MS);

    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshStatus(false);
    };
    const handleStatus = (event:Event) => {
      if ((event as CustomEvent).detail?.missionId === missionId) void refreshStatus(true);
    };

    window.addEventListener('muho:paper-status',handleStatus);
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleResume);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('muho:paper-status',handleStatus);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleResume);
      statusAbortRef.current?.abort();
    };
  }, [visible, missionId, generation, refreshStatus]);

  // Position & dismiss status popover
  useEffect(() => {
    if (!popoverOpen || typeof window === 'undefined') return;
    const updatePosition = () => {
      const rect = statusBtnRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPopoverPos({
        top: Math.round(rect.bottom + 6),
        right: Math.max(12, Math.round(window.innerWidth - rect.right)),
      });
    };
    updatePosition();

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (statusBtnRef.current?.contains(target)) return;
      const pop = document.querySelector('[data-testid="paper-sync-status-popover"]');
      if (pop?.contains(target)) return;
      setPopoverOpen(false);
    };

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('mousedown', handlePointerDown);
    };
  }, [popoverOpen]);

  const loadPreview = useCallback(async () => {
    if (!missionId || !generation) return;
    const reqContext = `${missionId}\0${generation}`;
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    setPreviewLoading(true);
    setDiffError(null);
    setDiffErrorNeedsReconnect(false);
    setPublishResults(null);
    try {
      const next = await previewOverleafSync(missionId, generation, controller.signal);
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        contextKeyRef.current !== reqContext ||
        !visibleRef.current
      ) {
        return;
      }
      setPreview(next);
      setPreviewStale(false);
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current || contextKeyRef.current !== reqContext) return;
      // Freeze submission when refresh fails so stale preview snapshots can never be confirmed.
      setPreviewStale(true);
      if (err instanceof OverleafApiError) {
        setDiffError(err.message);
        setDiffErrorNeedsReconnect(isReconnectErrorKind(err.kind));
        if (err.kind === 'expired' || err.kind === 'auth_expired') {
          setStatus((prev) => ({ ...prev, connection: 'expired' }));
        } else if (err.kind === 'offline') {
          setStatus((prev) => ({ ...prev, connection: 'offline' }));
        }
      } else {
        setDiffError(err instanceof Error ? err.message : syncTrForLocale(locale, 'error.unknown'));
      }
    } finally {
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
        setPreviewLoading(false);
      }
    }
  }, [missionId, generation, locale]);

  const openDiffModal = useCallback(() => {
    setWorkspaceDirty(readWorkspaceDirtyAttr(rootRef.current));
    setPopoverOpen(false);
    setModal('diff');
    void loadPreview();
  }, [loadPreview]);

  const loadHistory = useCallback(async () => {
    if (!missionId || !generation) return;
    const reqContext = `${missionId}\0${generation}`;
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;

    setHistoryLoading(true);
    setHistoryError(null);
    setRestoreResults(null);
    try {
      const list = await fetchOverleafHistory(missionId, generation, controller.signal);
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        contextKeyRef.current !== reqContext ||
        !visibleRef.current
      ) {
        return;
      }
      setHistoryEntries(list);
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current || contextKeyRef.current !== reqContext) return;
      setHistoryError(
        err instanceof Error ? err.message : syncTrForLocale(locale, 'error.unknown'),
      );
    } finally {
      if (historyAbortRef.current === controller) {
        historyAbortRef.current = null;
        setHistoryLoading(false);
      }
    }
  }, [missionId, generation, locale]);

  const openHistoryModal = useCallback(() => {
    setWorkspaceDirty(readWorkspaceDirtyAttr(rootRef.current));
    setPopoverOpen(false);
    setModal('history');
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (!visible) return;
    const snap = reloadModalOnShowRef.current;
    if (snap.modal === 'diff' && !snap.preview && !snap.previewLoading && !snap.diffError) {
      void loadPreview();
    } else if (
      snap.modal === 'history' &&
      snap.historyEntriesLength === 0 &&
      !snap.historyLoading &&
      !snap.historyError
    ) {
      void loadHistory();
    }
  }, [visible, loadPreview, loadHistory]);

  const handleDismissPrompt = useCallback(async () => {
    if (!missionId || !generation || dismissingPrompt) return;
    const reqContext = `${missionId}\0${generation}`;
    const targetRevision = status.revision;
    const targetKey = getPromptKey(status);

    setDismissingPrompt(true);
    try {
      await dismissOverleafPrompt(missionId, generation, targetRevision);
      if (!mountedRef.current || contextKeyRef.current !== reqContext) return;
      setDismissedPromptKey(targetKey);
      setStatus((prev) =>
        getPromptKey(prev) === targetKey ? { ...prev, pending: false } : prev,
      );
    } catch (err) {
      if (!mountedRef.current || contextKeyRef.current !== reqContext) return;
      if (err instanceof OverleafApiError && err.status === 409) {
        // Optimistic concurrency conflict: server already has a newer pending revision.
        setDismissedPromptKey(null);
        void refreshStatus(true);
        return;
      }
      showToast(err instanceof Error ? err.message : syncTrForLocale(locale, 'error.unknown'));
    } finally {
      if (mountedRef.current) {
        setDismissingPrompt(false);
      }
    }
  }, [missionId, generation, dismissingPrompt, status, locale, refreshStatus, showToast]);

  const handlePublish = useCallback(
    async (args: {
      files: string[];
      resolutions: Record<string, string>;
      schedule: boolean;
    }) => {
      if (!missionId || !generation || !preview || !preview.revision || args.files.length === 0) {
        return;
      }
      if (previewStale) {
        setDiffError(syncTrForLocale(locale, 'diff.staleFrozen'));
        return;
      }
      const dirtyNow = workspaceDirty || readWorkspaceDirtyAttr(rootRef.current);
      if (dirtyNow) {
        setWorkspaceDirty(true);
        setDiffError(syncTrForLocale(locale, 'diff.dirtyBlock'));
        return;
      }

      const reqContext = `${missionId}\0${generation}`;
      const reqMissionId = missionId;
      const reqNodeId = nodeId;
      const reqGeneration = generation;
      const reqPromptKey = getPromptKey(status);

      if (args.schedule) setScheduling(true);
      else setPublishing(true);
      setDiffError(null);
      setDiffErrorNeedsReconnect(false);

      try {
        const res = await publishOverleafSync(reqMissionId, {
          generation: reqGeneration,
          revision: preview.revision,
          files: args.files,
          ...(args.schedule ? { schedule: true } : { resolutions: args.resolutions }),
        });

        if (!mountedRef.current || contextKeyRef.current !== reqContext) return;

        if (args.schedule) {
          if (res.scheduled === true) {
            setStatus((prev) => ({ ...prev, scheduled: true, pending: false }));
            setDismissedPromptKey(reqPromptKey);
            setPreviewStale(false);
            setModal(null);
            if (visibleRef.current) {
              showToast(syncTrForLocale(locale, 'result.scheduled'));
            }
            void refreshStatus(true);
          } else {
            setPreviewStale(true);
            setDiffError(syncTrForLocale(locale, 'result.scheduleUnverified'));
            setModal('diff');
            void refreshStatus(true);
          }
          return;
        }

        const reconciled = reconcileFileResults(
          args.files,
          res,
          syncTrForLocale(locale, 'result.missingReceipt'),
        );

        for (const item of reconciled.results) {
          if (item.ok) {
            deleteConflictDraftsForPath(reqMissionId, reqGeneration, item.path);
          }
        }

        if (reconciled.okCount > 0) {
          dispatchPaperChanged(reqMissionId, reqNodeId);
        }

        if (reconciled.allVerifiedOk) {
          setStatus((prev) => ({ ...prev, pending: false, scheduled: false }));
          setDismissedPromptKey(reqPromptKey);
          setPublishResults(null);
          setPreviewStale(false);
          setModal(null);
          if (visibleRef.current) {
            showToast(syncTrForLocale(locale, 'result.syncedCount', reconciled.okCount));
          }
          void refreshStatus(true);
        } else {
          setPublishResults(reconciled.results);
          if (reconciled.unverifiedCount > 0) {
            setStatus((prev) => ({ ...prev, connection: 'unknown' }));
            setPreviewStale(true);
          } else if (reconciled.okCount > 0) {
            setPreviewStale(true);
          }
          setModal('diff');
          void refreshStatus(true);
        }
      } catch (err) {
        if (!mountedRef.current || contextKeyRef.current !== reqContext) return;
        if (err instanceof OverleafApiError) {
          setDiffError(err.message);
          setDiffErrorNeedsReconnect(isReconnectErrorKind(err.kind));
          if (err.kind === 'expired' || err.kind === 'auth_expired') {
            setStatus((prev) => ({ ...prev, connection: 'expired' }));
          } else if (err.kind === 'offline') {
            setStatus((prev) => ({ ...prev, connection: 'offline' }));
          } else if (err.status === 409) {
            setPreviewStale(true);
          }
        } else {
          setDiffError(
            err instanceof Error ? err.message : syncTrForLocale(locale, 'error.unknown'),
          );
        }
        setModal('diff');
      } finally {
        if (mountedRef.current) {
          setPublishing(false);
          setScheduling(false);
        }
      }
    },
    [
      missionId,
      nodeId,
      generation,
      preview,
      previewStale,
      workspaceDirty,
      status,
      locale,
      refreshStatus,
      showToast,
    ],
  );

  const handleCancelSchedule = useCallback(async () => {
    if (!missionId || !generation || cancellingSchedule) return;
    const reqContext = `${missionId}\0${generation}`;
    setCancellingSchedule(true);
    try {
      await cancelOverleafSchedule(missionId, generation);
      if (!mountedRef.current || contextKeyRef.current !== reqContext) return;
      setStatus((prev) => ({ ...prev, scheduled: false }));
      if (visibleRef.current) {
        showToast(syncTrForLocale(locale, 'result.cancelled'));
      }
      void refreshStatus(true);
    } catch (err) {
      if (!mountedRef.current || contextKeyRef.current !== reqContext) return;
      const msg = err instanceof Error ? err.message : syncTrForLocale(locale, 'error.unknown');
      if (modal === 'diff') setDiffError(msg);
      else showToast(msg);
    } finally {
      if (mountedRef.current) {
        setCancellingSchedule(false);
      }
    }
  }, [missionId, generation, cancellingSchedule, locale, modal, refreshStatus, showToast]);

  const handleRestoreHistory = useCallback(
    async (id: string) => {
      if (!missionId || !generation || restoringId !== null) return;
      const dirtyNow = workspaceDirty || readWorkspaceDirtyAttr(rootRef.current);
      if (dirtyNow) {
        setWorkspaceDirty(true);
        setHistoryError(syncTrForLocale(locale, 'history.dirtyBlock'));
        return;
      }

      const reqContext = `${missionId}\0${generation}`;
      const reqMissionId = missionId;
      const reqNodeId = nodeId;
      const targetEntry = historyEntries.find((e) => e.id === id);
      const expectedPaths = targetEntry?.files.map((f) => f.path) ?? [];

      setRestoringId(id);
      setHistoryError(null);
      setRestoreResults(null);
      try {
        const res = await restoreOverleafHistory(reqMissionId, generation, id);
        if (!mountedRef.current || contextKeyRef.current !== reqContext) return;

        const reconciled = reconcileFileResults(
          expectedPaths,
          res,
          syncTrForLocale(locale, 'result.missingReceipt'),
        );

        if (reconciled.okCount > 0) {
          dispatchPaperChanged(reqMissionId, reqNodeId);
        }

        if (reconciled.allVerifiedOk) {
          setRestoreResults(null);
          setModal(null);
          if (visibleRef.current) {
            showToast(syncTrForLocale(locale, 'history.restoredCount', reconciled.okCount));
          }
          void refreshStatus(true);
        } else {
          setRestoreResults(reconciled.results);
          setHistoryError(
            reconciled.unverifiedCount > 0
              ? syncTrForLocale(
                  locale,
                  'history.restoreUnverified',
                  reconciled.okCount,
                  reconciled.unverifiedCount,
                  reconciled.failedCount,
                )
              : syncTrForLocale(
                  locale,
                  'history.restorePartialError',
                  reconciled.okCount,
                  reconciled.failedCount,
                ),
          );
          void refreshStatus(true);
        }
      } catch (err) {
        if (!mountedRef.current || contextKeyRef.current !== reqContext) return;
        setHistoryError(
          err instanceof Error ? err.message : syncTrForLocale(locale, 'error.unknown'),
        );
      } finally {
        if (mountedRef.current) {
          setRestoringId(null);
        }
      }
    },
    [
      missionId,
      nodeId,
      generation,
      restoringId,
      workspaceDirty,
      historyEntries,
      locale,
      refreshStatus,
      showToast,
    ],
  );

  const handleStatusClick = () => {
    if (status.connection !== 'ready' && onReconnect) {
      onReconnect();
      return;
    }
    setPopoverOpen((prev) => !prev);
  };

  const hasChanges = status.changed > 0 || status.pending;
  const ready = status.connection === 'ready';
  const countLabel = status.changed > 99 ? '99+' : String(status.changed);

  const syncButtonLabel = status.scheduled
    ? syncTrForLocale(locale, 'toolbar.scheduled')
    : hasChanges
      ? syncTrForLocale(locale, 'toolbar.sync')
      : syncTrForLocale(locale, 'toolbar.check');

  const connLabel = syncTrForLocale(locale, `conn.${status.connection}`);
  const statusTooltip = status.scheduled
    ? `${connLabel} · ${syncTrForLocale(locale, 'toolbar.scheduledHint')}`
    : `${connLabel} · ${
        status.lastCheck
          ? syncTrForLocale(locale, 'toolbar.lastCheck', formatSyncTimestamp(status.lastCheck, locale))
          : syncTrForLocale(locale, 'toolbar.neverChecked')
      }`;

  const renderConnectionIcon = () => {
    if (status.connection === 'expired') return <KeyRound className="h-3.5 w-3.5" />;
    if (status.connection === 'offline') return <CloudOff className="h-3.5 w-3.5" />;
    if (status.connection === 'unknown') return <AlertTriangle className="h-3.5 w-3.5" />;
    return <Cloud className="h-3.5 w-3.5" />;
  };

  const currentPromptKey = getPromptKey(status);
  const isPromptDismissed = dismissedPromptKey !== null && dismissedPromptKey === currentPromptKey;
  const showPrompt =
    visible && statusLoaded && status.pending && !isPromptDismissed && modal === null;

  return (
    <div
      ref={rootRef}
      data-testid="paper-sync-controls"
      className="inline-flex max-w-[150px] shrink-0 items-center gap-1"
    >
      {/* 1. Compact connection / schedule status button */}
      <button
        ref={statusBtnRef}
        type="button"
        onClick={handleStatusClick}
        title={statusTooltip}
        aria-label={statusTooltip}
        aria-expanded={popoverOpen}
        className={`relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-elevated ${connectionIconClass(status.connection)}`}
      >
        {renderConnectionIcon()}
        <span
          aria-hidden="true"
          className={`absolute right-1 bottom-1 h-1.5 w-1.5 rounded-full ring-1 ring-surface ${connectionDotClass(status.connection, status.scheduled)}`}
        />
      </button>

      {/* 2. History button */}
      <button
        type="button"
        onClick={openHistoryModal}
        title={syncTrForLocale(locale, 'toolbar.history')}
        aria-label={syncTrForLocale(locale, 'toolbar.history')}
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-secondary transition-colors hover:bg-elevated hover:text-primary"
      >
        <History className="h-3.5 w-3.5" />
      </button>

      {/* 3. Primary Sync / Check button (icon-only on narrow screens, <=150px total) */}
      <button
        type="button"
        onClick={openDiffModal}
        title={hasChanges ? `${syncButtonLabel} (${status.changed})` : syncButtonLabel}
        aria-label={syncButtonLabel}
        className={`relative inline-flex h-7 min-w-0 shrink cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-[12px] font-medium transition-colors sm:px-2 ${
          ready && hasChanges
            ? 'bg-emerald-700 text-white hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500'
            : 'border border-hairline bg-elevated/80 text-primary hover:bg-subtle'
        }`}
      >
        {previewLoading ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : status.scheduled ? (
          <Timer className="h-3.5 w-3.5 shrink-0" />
        ) : hasChanges ? (
          <ArrowUpFromLine className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${statusLoading ? 'animate-spin' : ''}`} />
        )}
        <span className="hidden truncate sm:inline">{syncButtonLabel}</span>
        {status.changed > 0 && (
          <>
            <span
              className={`hidden rounded px-1 py-px font-mono-code text-[10px] leading-none tabular-nums sm:inline ${
                ready && hasChanges
                  ? 'bg-white/20 text-white'
                  : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {countLabel}
            </span>
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 ring-1 ring-surface sm:hidden"
            />
          </>
        )}
      </button>

      {/* Status & Schedule Popover */}
      {visible &&
        popoverOpen &&
        popoverPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-testid="paper-sync-status-popover"
            role="dialog"
            aria-label={syncTrForLocale(locale, 'toolbar.status')}
            style={{ top: `${popoverPos.top}px`, right: `${popoverPos.right}px` }}
            className="fixed z-40 w-60 rounded-xl border border-strong bg-surface p-3 text-[12px] shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-primary">
                <span
                  className={`h-2 w-2 rounded-full ${connectionDotClass(status.connection, status.scheduled)}`}
                />
                <span>{connLabel}</span>
              </div>
              <span className="text-[11px] text-muted">
                {status.intervalMinutes > 0
                  ? syncTrForLocale(locale, 'toolbar.interval', status.intervalMinutes)
                  : syncTrForLocale(locale, 'toolbar.manualOnly')}
              </span>
            </div>

            <div className="mt-2 space-y-1 text-[11.5px] text-secondary">
              <div>
                {status.changed > 0
                  ? syncTrForLocale(locale, 'toolbar.changedCount', status.changed)
                  : syncTrForLocale(locale, 'toolbar.syncedClean')}
              </div>
              <div className="text-muted">
                {status.lastCheck
                  ? syncTrForLocale(
                      locale,
                      'toolbar.lastCheck',
                      formatSyncTimestamp(status.lastCheck, locale),
                    )
                  : syncTrForLocale(locale, 'toolbar.neverChecked')}
              </div>
            </div>

            {status.scheduled && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11.5px] text-emerald-800 dark:text-emerald-200">
                <span className="truncate">{syncTrForLocale(locale, 'toolbar.scheduledHint')}</span>
                <button
                  type="button"
                  disabled={cancellingSchedule}
                  onClick={() => void handleCancelSchedule()}
                  className="shrink-0 cursor-pointer font-medium underline hover:opacity-80 disabled:opacity-50"
                >
                  {syncTrForLocale(locale, 'toolbar.cancelSchedule')}
                </button>
              </div>
            )}

            <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-hairline pt-2.5">
              {!ready && onReconnect && (
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false);
                    onReconnect();
                  }}
                  className="cursor-pointer rounded-md border border-hairline bg-canvas px-2.5 py-1 text-[11.5px] font-medium text-primary hover:bg-elevated"
                >
                  {status.connection === 'expired'
                    ? syncTrForLocale(locale, 'toolbar.relogin')
                    : syncTrForLocale(locale, 'toolbar.reconnect')}
                </button>
              )}
              <button
                type="button"
                disabled={statusLoading}
                onClick={() => void refreshStatus(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-elevated px-2.5 py-1 text-[11.5px] font-medium text-primary hover:bg-subtle disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${statusLoading ? 'animate-spin' : ''}`} />
                <span>{syncTrForLocale(locale, 'toolbar.checkNow')}</span>
              </button>
            </div>
          </div>,
          document.body,
        )}

      {/* Lightweight non-blocking pending prompt (reserved in-flow row in workspace) */}
      {showPrompt && (
        <SyncPromptBar
          anchorElement={rootRef.current}
          changed={status.changed}
          connection={status.connection}
          locale={locale}
          dismissing={dismissingPrompt}
          workspaceDirty={workspaceDirty}
          onDismiss={() => void handleDismissPrompt()}
          onReview={openDiffModal}
          onReconnect={onReconnect}
        />
      )}

      {/* Diff / Conflict / Publish / Schedule Modal */}
      {visible && modal === 'diff' && (
        <SyncDiffModal
          missionId={missionId}
          generation={generation}
          locale={locale}
          status={status}
          preview={preview}
          loading={previewLoading}
          publishing={publishing}
          scheduling={scheduling}
          cancellingSchedule={cancellingSchedule}
          previewStale={previewStale}
          workspaceDirty={workspaceDirty}
          errorMessage={diffError}
          errorNeedsReconnect={diffErrorNeedsReconnect}
          publishResults={publishResults}
          onRefresh={() => void loadPreview()}
          onPublish={(payload) => void handlePublish(payload)}
          onCancelSchedule={() => void handleCancelSchedule()}
          onReconnect={onReconnect}
          onClose={() => {
            setModal(null);
            setPublishResults(null);
            setDiffError(null);
          }}
        />
      )}

      {/* History & Local Restore Modal */}
      {visible && modal === 'history' && (
        <SyncHistoryModal
          locale={locale}
          entries={historyEntries}
          loading={historyLoading}
          restoringId={restoringId}
          workspaceDirty={workspaceDirty}
          errorMessage={historyError}
          restoreResults={restoreResults}
          onRefresh={() => void loadHistory()}
          onRestore={(id) => void handleRestoreHistory(id)}
          onClose={() => {
            setModal(null);
            setHistoryError(null);
            setRestoreResults(null);
          }}
        />
      )}

      {/* Brief status toast */}
      {visible &&
        toast &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed bottom-14 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-strong bg-surface/95 px-3.5 py-2 text-[12.5px] font-medium text-primary shadow-xl backdrop-blur-md"
          >
            {toast}
          </div>,
          document.body,
        )}
    </div>
  );
};

export default PaperSyncControls;
