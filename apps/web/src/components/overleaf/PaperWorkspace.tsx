import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  Cloud,
  Columns2,
  Cpu,
  Crosshair,
  FileCode2,
  FileText,
  Loader2,
  MoreHorizontal,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Save,
  Search,
  SplitSquareHorizontal,
  Terminal as TerminalIcon,
  WrapText,
  X,
} from 'lucide-react';
import { daemonApi } from '../../api/daemonClient';
import type { MissionFileEntry, MissionFileScope } from '../../types/muho';
import { CodeEditor, type CodeEditorCursor } from '../files/CodeEditor';
import {
  fetchCompiledPdf,
  getLastCompile,
  isLocalCompilerMissingError,
  PaperApiError,
  synctexForward,
  synctexInverse,
  triggerCompile,
} from './api';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { usePaperLocale } from './i18n';
import {
  basenameRelPath,
  clampSplitRatio,
  detectRootTexDoc,
  dirnameRelPath,
  getPaperDraftBuffers,
  loadPaperWorkspaceState,
  normalizeRelPath,
  paperDraftScopeKey,
  parseLatexIncludes,
  parseLatexOutline,
  reconcilePaperBufferWithDisk,
  savePaperWorkspaceState,
  shouldSkipWorkspaceShortcut,
  syncPaperDraftBuffers,
} from './latexUtils';
import { PaperSidebar } from './PaperSidebar';
import { PdfPreviewPane } from './PdfPreviewPane';
import type {
  PaperCompileResult,
  PaperCompileSource,
  PaperDiagnostic,
  PaperDraftBuffer,
  PaperFileLoadFailure,
  PaperPdfAsset,
  PaperPdfHighlight,
  PaperSidebarTab,
  PaperViewMode,
  PaperWorkspaceProps,
  PdfFitMode,
} from './types';
import './paperWorkspace.css';

interface NonTextFileNotice {
  path: string;
  status: 'binary' | 'too_large' | 'image';
  size: number;
  imageUrl?: string;
}

interface InFlightSaveEntry {
  promise: Promise<boolean>;
  savingContent: string;
  force: boolean;
  needsFollowUp: boolean;
  followUpForce: boolean;
  followUpPromise: Promise<boolean> | null;
  resolveFollowUp: ((ok: boolean) => void) | null;
}

const MODE_ORDER: readonly PaperViewMode[] = [
  'terminal',
  'source',
  'split',
  'terminal-pdf',
  'pdf',
];

function extractErrorKind(err: unknown): string {
  if (err && typeof err === 'object' && 'kind' in err) {
    const kind = (err as { kind?: unknown }).kind;
    if (typeof kind === 'string' && kind.trim()) return kind.trim();
  }
  if (err && typeof err === 'object' && 'status' in err) {
    const status = (err as { status?: unknown }).status;
    if (status === 409) return 'conflict';
  }
  return 'error';
}

export const PaperWorkspace: React.FC<PaperWorkspaceProps> = ({
  missionId,
  nodeId,
  generation,
  visible,
  rootDoc: propRootDoc,
  children,
  actions,
}) => {
  const { t } = usePaperLocale();
  const scope: MissionFileScope = `node:${nodeId}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  // Persisted UI state (restored per missionId + nodeId)
  const initialPersisted = useMemo(
    () => loadPaperWorkspaceState(missionId, nodeId, propRootDoc),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [missionId, nodeId],
  );

  const [mode, setMode] = useState<PaperViewMode>(initialPersisted.mode);
  const [splitRatio, setSplitRatio] = useState<number>(initialPersisted.splitRatio);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(initialPersisted.sidebarOpen);
  const [sidebarTab, setSidebarTab] = useState<PaperSidebarTab>(initialPersisted.sidebarTab);
  const [activeFile, setActiveFile] = useState<string | null>(initialPersisted.activeFile);
  const [selectedRootDoc, setSelectedRootDoc] = useState<string | null>(
    propRootDoc ? normalizeRelPath(propRootDoc) : initialPersisted.rootDoc ?? null,
  );
  const [compileSource, setCompileSource] = useState<PaperCompileSource>(
    initialPersisted.compileSource,
  );
  const [softWrap, setSoftWrap] = useState<boolean>(initialPersisted.softWrap);
  const [showBuildArtifacts, setShowBuildArtifacts] = useState<boolean>(
    initialPersisted.showBuildArtifacts,
  );
  const [pdfZoom, setPdfZoom] = useState<number>(initialPersisted.pdfZoom);
  const [pdfFitMode, setPdfFitMode] = useState<PdfFitMode>(initialPersisted.pdfFitMode);
  const [pdfPage, setPdfPage] = useState<number>(initialPersisted.pdfPage);
  const [pdfScrollTop, setPdfScrollTop] = useState<number>(initialPersisted.pdfScrollTop);

  // Container responsive measurements
  const [containerWidth, setContainerWidth] = useState<number>(1100);
  const isNarrow = containerWidth < 760;
  const isCompactTopBar = containerWidth < 740;
  const isUltraCompact = containerWidth < 520;

  // File tree state
  const [dirEntries, setDirEntries] = useState<Record<string, MissionFileEntry[]>>({});
  const dirEntriesRef = useRef<Record<string, MissionFileEntry[]>>(dirEntries);
  dirEntriesRef.current = dirEntries;
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [filesError, setFilesError] = useState<string | null>(null);

  const scopeKey = useMemo(
    () => paperDraftScopeKey(missionId, nodeId, generation),
    [missionId, nodeId, generation],
  );
  const scopeKeyRef = useRef<string>(scopeKey);
  scopeKeyRef.current = scopeKey;
  const scopeIdentityRef = useRef({ missionId, nodeId, generation });
  scopeIdentityRef.current = { missionId, nodeId, generation };

  // Multi-file draft buffers hydrated from out-of-mount in-memory store
  const [drafts, setDrafts] = useState<Record<string, PaperDraftBuffer>>(() =>
    getPaperDraftBuffers(missionId, nodeId, generation),
  );
  const draftsRef = useRef<Record<string, PaperDraftBuffer>>(drafts);
  draftsRef.current = drafts;

  const activeFileRef = useRef<string | null>(activeFile);
  activeFileRef.current = activeFile;

  const [fileLoadingPath, setFileLoadingPath] = useState<string | null>(null);
  const [fileLoadFailure, setFileLoadFailure] = useState<PaperFileLoadFailure | null>(null);
  const [nonTextFile, setNonTextFile] = useState<NonTextFileNotice | null>(null);

  // Editor interaction state
  const [cursor, setCursor] = useState<CodeEditorCursor>({
    line: 1,
    col: 1,
    selectionLength: 0,
  });
  const [isComposing, setIsComposing] = useState<boolean>(false);
  const [highlightTarget, setHighlightTarget] = useState<{ line: number; nonce: number } | null>(
    null,
  );
  const [openSearchNonce, setOpenSearchNonce] = useState<number>(0);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);
  const [showConflictDiff, setShowConflictDiff] = useState<boolean>(false);
  const [editorMenuOpen, setEditorMenuOpen] = useState<boolean>(false);
  const [sourceMenuOpen, setSourceMenuOpen] = useState<boolean>(false);
  const [draggingSplit, setDraggingSplit] = useState<boolean>(false);

  // Compile, PDF & SyncTeX state
  // `latestCompileBuild` is the newest successful compile metadata;
  // `pendingPdfAsset` holds downloaded PDF bytes awaiting PDF.js decode;
  // `displayedPdf` is atomically switched ONLY after PDF.js decode succeeds.
  const [hasActivatedPdf, setHasActivatedPdf] = useState<boolean>(false);
  const [latestCompileBuild, setLatestCompileBuild] = useState<PaperCompileResult | null>(null);
  const latestCompileBuildRef = useRef<PaperCompileResult | null>(latestCompileBuild);
  latestCompileBuildRef.current = latestCompileBuild;
  const [pendingPdfAsset, setPendingPdfAsset] = useState<PaperPdfAsset | null>(null);
  const [displayedPdf, setDisplayedPdf] = useState<PaperPdfAsset | null>(null);
  const displayedPdfRef = useRef<PaperPdfAsset | null>(displayedPdf);
  displayedPdfRef.current = displayedPdf;
  const [latestDiagnostics, setLatestDiagnostics] = useState<PaperDiagnostic[]>([]);
  const [latestLog, setLatestLog] = useState<string | undefined>(undefined);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [compileFailed, setCompileFailed] = useState<boolean>(false);
  const [compiling, setCompiling] = useState<boolean>(false);
  const [compileRestoring, setCompileRestoring] = useState<boolean>(false);
  const [localCompilerMissing, setLocalCompilerMissing] = useState<boolean>(false);
  const [pdfOutdated, setPdfOutdated] = useState<boolean>(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState<boolean>(false);

  const [pdfLoading, setPdfLoading] = useState<boolean>(false);
  const [pdfErrorState, setPdfErrorState] = useState<{
    revision: string;
    message: string;
  } | null>(null);
  const [pdfHighlight, setPdfHighlight] = useState<PaperPdfHighlight | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  const editorMenuRef = useRef<HTMLDivElement>(null);
  const sourceMenuRef = useRef<HTMLDivElement>(null);
  const prevVisibleRef = useRef<boolean>(visible);
  const visibleRef = useRef<boolean>(visible);
  visibleRef.current = visible;
  const prevScopeRef = useRef<{ missionId: string; nodeId: string; generation: string }>({
    missionId,
    nodeId,
    generation,
  });
  const loadedCompileGenRef = useRef<string | null>(null);
  const compileRestoreAbortRef = useRef<AbortController | null>(null);
  const compileAbortRef = useRef<AbortController | null>(null);
  const pdfAbortRef = useRef<AbortController | null>(null);
  const compileSeqRef = useRef<number>(0);
  const pdfFetchSeqRef = useRef<number>(0);
  const loadingPdfRevisionRef = useRef<string | null>(null);
  const editEpochRef = useRef<number>(0);
  const fileReadSeqRef = useRef<Map<string, number>>(new Map());
  const fileMutationSeqRef = useRef<Map<string, number>>(new Map());
  const inFlightSavesRef = useRef<Map<string, InFlightSaveEntry>>(new Map());
  const pendingPaperChangedRef = useRef<boolean>(false);
  const mountRevalidatedKeyRef = useRef<string | null>(null);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const syncToastTimerRef = useRef<number | null>(null);

  const updateDrafts = useCallback(
    (
      updater:
        | Record<string, PaperDraftBuffer>
        | ((prev: Record<string, PaperDraftBuffer>) => Record<string, PaperDraftBuffer>),
    ) => {
      setDrafts((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next !== prev) {
          draftsRef.current = next;
          const { missionId: m, nodeId: n, generation: g } = scopeIdentityRef.current;
          syncPaperDraftBuffers(m, n, g, next);
        }
        return next;
      });
    },
    [],
  );

  // Hydrate drafts & reset transient state ONLY when (missionId, nodeId, generation) actually changes
  useEffect(() => {
    const prev = prevScopeRef.current;
    const nodeChanged = prev.missionId !== missionId || prev.nodeId !== nodeId;
    const genChanged = prev.generation !== generation;
    if (!nodeChanged && !genChanged) return;

    // Persist outgoing scope's drafts before switching
    syncPaperDraftBuffers(prev.missionId, prev.nodeId, prev.generation, draftsRef.current);
    prevScopeRef.current = { missionId, nodeId, generation };

    compileRestoreAbortRef.current?.abort();
    compileAbortRef.current?.abort();
    pdfAbortRef.current?.abort();
    compileSeqRef.current += 1;
    pdfFetchSeqRef.current += 1;
    loadingPdfRevisionRef.current = null;
    fileReadSeqRef.current.clear();
    fileMutationSeqRef.current.clear();
    inFlightSavesRef.current.clear();
    pendingPaperChangedRef.current = false;
    mountRevalidatedKeyRef.current = null;

    const restoredDrafts = getPaperDraftBuffers(missionId, nodeId, generation);
    draftsRef.current = restoredDrafts;
    setDrafts(restoredDrafts);

    setLatestCompileBuild(null);
    setPendingPdfAsset(null);
    setDisplayedPdf(null);
    setLatestDiagnostics([]);
    setLatestLog(undefined);
    setCompileError(null);
    setCompileFailed(false);
    setCompiling(false);
    setCompileRestoring(false);
    setLocalCompilerMissing(false);
    setPdfOutdated(false);
    setPdfLoading(false);
    setPdfErrorState(null);
    setFileLoadingPath(null);
    setFileLoadFailure(null);
    setNonTextFile(null);
    setSaveState('idle');
    setSaveErrorMsg(null);
    setShowConflictDiff(false);
    loadedCompileGenRef.current = null;

    if (nodeChanged) {
      const next = loadPaperWorkspaceState(missionId, nodeId, propRootDoc);
      setMode(next.mode);
      setSplitRatio(next.splitRatio);
      setSidebarOpen(next.sidebarOpen);
      setSidebarTab(next.sidebarTab);
      setActiveFile(next.activeFile);
      setSelectedRootDoc(propRootDoc ? normalizeRelPath(propRootDoc) : next.rootDoc ?? null);
      setCompileSource(next.compileSource);
      setSoftWrap(next.softWrap);
      setShowBuildArtifacts(next.showBuildArtifacts);
      setPdfZoom(next.pdfZoom);
      setPdfFitMode(next.pdfFitMode);
      setPdfPage(next.pdfPage);
      setPdfScrollTop(next.pdfScrollTop);
      setDirEntries({});
      setExpandedDirs(new Set());
      setFilesError(null);
      setNonTextFile(null);
      setFileLoadFailure(null);
    }
    // Intentionally exclude propRootDoc so async rootDoc arrival never wipes drafts or compile cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missionId, nodeId, generation]);

  // Update rootDoc if propRootDoc changes externally and user hasn't picked a custom one
  useEffect(() => {
    if (propRootDoc) {
      const clean = normalizeRelPath(propRootDoc);
      setSelectedRootDoc((prev) => prev ?? clean);
    }
  }, [propRootDoc]);

  // Persist workspace preferences
  useEffect(() => {
    savePaperWorkspaceState(missionId, nodeId, {
      mode,
      splitRatio,
      sidebarOpen,
      sidebarTab,
      activeFile,
      rootDoc: selectedRootDoc ?? undefined,
      compileSource,
      softWrap,
      showBuildArtifacts,
      pdfZoom,
      pdfFitMode,
      pdfPage,
      pdfScrollTop,
    });
  }, [
    missionId,
    nodeId,
    mode,
    splitRatio,
    sidebarOpen,
    sidebarTab,
    activeFile,
    selectedRootDoc,
    compileSource,
    softWrap,
    showBuildArtifacts,
    pdfZoom,
    pdfFitMode,
    pdfPage,
    pdfScrollTop,
  ]);

  // Track container width for responsive narrow layout
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let prevNarrow = el.clientWidth > 0 && el.clientWidth < 760;
    const update = () => {
      if (el.clientWidth <= 0) return;
      setContainerWidth(el.clientWidth);
      const nextNarrow = el.clientWidth < 760;
      if (nextNarrow && !prevNarrow) {
        setSidebarOpen(false);
      }
      prevNarrow = nextNarrow;
    };
    if (prevNarrow) {
      setSidebarOpen(false);
    }
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Cleanup requests, timers, and flush in-memory drafts on unmount
  useEffect(() => {
    return () => {
      const { missionId: m, nodeId: n, generation: g } = scopeIdentityRef.current;
      syncPaperDraftBuffers(m, n, g, draftsRef.current);
      compileRestoreAbortRef.current?.abort();
      compileAbortRef.current?.abort();
      pdfAbortRef.current?.abort();
      if (savedBadgeTimerRef.current !== null) window.clearTimeout(savedBadgeTimerRef.current);
      if (syncToastTimerRef.current !== null) window.clearTimeout(syncToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const url = nonTextFile?.imageUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [nonTextFile?.imageUrl]);

  // Close popovers on outside click
  useEffect(() => {
    if (!editorMenuOpen && !sourceMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target instanceof globalThis.Node ? e.target : null;
      if (editorMenuOpen && target && !editorMenuRef.current?.contains(target)) {
        setEditorMenuOpen(false);
      }
      if (sourceMenuOpen && target && !sourceMenuRef.current?.contains(target)) {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [editorMenuOpen, sourceMenuOpen]);

  const showTerminal = mode === 'terminal' || mode === 'terminal-pdf';
  const showSource = mode === 'source' || mode === 'split';
  const showPdf = mode === 'split' || mode === 'terminal-pdf' || mode === 'pdf';
  const isSplitMode = mode === 'split' || mode === 'terminal-pdf';
  const showSidebarControl = showSource || mode === 'pdf';
  const showSourceRef = useRef<boolean>(showSource);
  showSourceRef.current = showSource;
  const showPdfRef = useRef<boolean>(showPdf);
  showPdfRef.current = showPdf;

  // Activate PDF pane lazily only when actually visible
  useEffect(() => {
    if (visible && showPdf && !hasActivatedPdf) {
      setHasActivatedPdf(true);
    }
  }, [visible, showPdf, hasActivatedPdf]);

  // Refit kept-alive xterm terminal whenever terminal pane becomes visible or resizes
  useEffect(() => {
    if (!visible || !showTerminal || typeof window === 'undefined') return;
    const raf = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, showTerminal, mode, splitRatio, sidebarOpen, isNarrow]);

  const flashSyncToast = useCallback((msg: string) => {
    setSyncToast(msg);
    if (syncToastTimerRef.current !== null) {
      window.clearTimeout(syncToastTimerRef.current);
    }
    syncToastTimerRef.current = window.setTimeout(() => {
      syncToastTimerRef.current = null;
      setSyncToast(null);
    }, 2800);
  }, []);

  // Load directory listing via daemonApi (node scope)
  const loadDirectory = useCallback(
    async (dirPath: string) => {
      const cleanDir = normalizeRelPath(dirPath);
      setLoadingDirs((prev) => new Set(prev).add(cleanDir));
      if (cleanDir === '') setFilesError(null);
      try {
        const res = await daemonApi.listMissionFiles(missionId, scope, cleanDir);
        setDirEntries((prev) => ({
          ...prev,
          [cleanDir]: res.entries,
        }));
        if (cleanDir === '') {
          const detected = detectRootTexDoc(res.entries, selectedRootDoc ?? propRootDoc);
          if (detected) {
            setSelectedRootDoc((prev) => prev ?? detected);
            setActiveFile((prev) => prev ?? detected);
          }
        }
      } catch (err) {
        if (cleanDir === '') {
          setFilesError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(cleanDir);
          return next;
        });
      }
    },
    [missionId, propRootDoc, scope, selectedRootDoc],
  );

  // Silently revalidate an already-loaded buffer against disk without clobbering unsaved edits
  // or letting pre-save responses overwrite newer saves.
  const revalidateLoadedFile = useCallback(
    async (
      filePath: string,
      options?: { bustEtag?: boolean; markPdfOutdatedOnChange?: boolean },
    ) => {
      const cleanPath = normalizeRelPath(filePath);
      const existing = draftsRef.current[cleanPath];
      if (!existing) return;

      const startedScope = scopeKeyRef.current;
      const startedMutationSeq = fileMutationSeqRef.current.get(cleanPath) ?? 0;
      try {
        const res = await daemonApi.readMissionFileWithEtag(
          missionId,
          scope,
          cleanPath,
          options?.bustEtag ? undefined : { ifNoneMatch: existing.etag },
        );
        if (scopeKeyRef.current !== startedScope) return;
        if ((fileMutationSeqRef.current.get(cleanPath) ?? 0) !== startedMutationSeq) return;
        if (res.notModified || res.data.status !== 'ok') return;

        const disk = {
          content: res.data.content ?? '',
          mtimeMs: res.data.mtimeMs,
          etag: res.etag,
          size: res.data.size,
        };
        let didChange = false;
        updateDrafts((prev) => {
          const cur = prev[cleanPath];
          if (!cur) return prev;
          const reconciled = reconcilePaperBufferWithDisk(cur, disk);
          didChange = reconciled.changed;
          if (reconciled.next === cur) return prev;
          return {
            ...prev,
            [cleanPath]: reconciled.next,
          };
        });
        if (didChange) {
          editEpochRef.current += 1;
        }
        if (
          (didChange || options?.markPdfOutdatedOnChange) &&
          (latestCompileBuildRef.current || displayedPdfRef.current)
        ) {
          setPdfOutdated(true);
        }
      } catch {
        // Silent background revalidation error ignored
      }
    },
    [missionId, scope, updateDrafts],
  );

  // Open a file from workspace (preserving existing unsaved drafts!)
  const openFile = useCallback(
    async (
      filePath: string,
      options?: { forceReloadFromDisk?: boolean; line?: number },
    ) => {
      const cleanPath = normalizeRelPath(filePath);
      if (!cleanPath) return;

      // Ensure parent directories are expanded so file is visible in tree
      const parentDir = dirnameRelPath(cleanPath);
      if (parentDir) {
        const parts = parentDir.split('/');
        const ancestors: string[] = [];
        let acc = '';
        for (const p of parts) {
          acc = acc ? `${acc}/${p}` : p;
          ancestors.push(acc);
        }
        setExpandedDirs((prev) => {
          const next = new Set(prev);
          for (const a of ancestors) next.add(a);
          return next;
        });
        for (const a of ancestors) {
          if (!dirEntriesRef.current[a]) {
            void loadDirectory(a);
          }
        }
      }

      setActiveFile(cleanPath);
      setFileLoadFailure(null);
      setSaveErrorMsg(null);
      setShowConflictDiff(false);

      if (typeof options?.line === 'number' && options.line > 0) {
        setHighlightTarget((prev) => ({
          line: options.line!,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      }

      const existing = draftsRef.current[cleanPath];
      if (existing && !options?.forceReloadFromDisk) {
        setNonTextFile(null);
        void revalidateLoadedFile(cleanPath);
        return;
      }

      const startedScope = scopeKeyRef.current;
      const reqSeq = (fileReadSeqRef.current.get(cleanPath) ?? 0) + 1;
      fileReadSeqRef.current.set(cleanPath, reqSeq);
      setFileLoadingPath(cleanPath);
      setNonTextFile(null);
      try {
        const res = await daemonApi.readMissionFileWithEtag(missionId, scope, cleanPath);
        if (
          scopeKeyRef.current !== startedScope ||
          fileReadSeqRef.current.get(cleanPath) !== reqSeq
        ) {
          return;
        }
        if (res.notModified) return;
        const data = res.data;
        if (data.status === 'image') {
          const blob = await daemonApi.fetchMissionFileImageBlob(missionId, scope, cleanPath);
          if (
            scopeKeyRef.current !== startedScope ||
            fileReadSeqRef.current.get(cleanPath) !== reqSeq
          ) {
            return;
          }
          const imageUrl = blob ? URL.createObjectURL(blob) : undefined;
          if (activeFileRef.current === cleanPath) {
            setNonTextFile({ path: cleanPath, status: 'image', size: data.size, imageUrl });
          } else if (imageUrl) {
            URL.revokeObjectURL(imageUrl);
          }
          return;
        }
        if (data.status === 'binary' || data.status === 'too_large') {
          if (activeFileRef.current === cleanPath) {
            setNonTextFile({ path: cleanPath, status: data.status, size: data.size });
          }
          return;
        }
        const text = data.content ?? '';
        if (options?.forceReloadFromDisk) {
          fileMutationSeqRef.current.set(
            cleanPath,
            (fileMutationSeqRef.current.get(cleanPath) ?? 0) + 1,
          );
        }
        updateDrafts((prev) => {
          const cur = prev[cleanPath];
          // Never clobber an unsaved dirty draft when a non-forced read resolves late
          if (!options?.forceReloadFromDisk && cur && cur.content !== cur.baseContent) {
            const reconciled = reconcilePaperBufferWithDisk(cur, {
              content: text,
              mtimeMs: data.mtimeMs,
              etag: res.etag,
              size: data.size,
            });
            return reconciled.next === cur
              ? prev
              : {
                  ...prev,
                  [cleanPath]: reconciled.next,
                };
          }
          return {
            ...prev,
            [cleanPath]: {
              path: cleanPath,
              content: text,
              baseContent: text,
              baseMtimeMs: data.mtimeMs,
              etag: res.etag,
              size: data.size,
              language: data.language,
              externalConflict: null,
            },
          };
        });
      } catch (err) {
        if (
          scopeKeyRef.current !== startedScope ||
          fileReadSeqRef.current.get(cleanPath) !== reqSeq
        ) {
          return;
        }
        setFileLoadFailure({
          path: cleanPath,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (fileReadSeqRef.current.get(cleanPath) === reqSeq) {
          setFileLoadingPath((cur) => (cur === cleanPath ? null : cur));
        }
      }
    },
    [loadDirectory, missionId, revalidateLoadedFile, scope, updateDrafts],
  );

  // Load root directory when workspace becomes visible in source/split/pdf mode
  useEffect(() => {
    if (!visible) return;
    if (!showSource && !showPdf) return;
    if (!dirEntries[''] && !filesError && !loadingDirs.has('')) {
      void loadDirectory('');
    }
  }, [visible, showSource, showPdf, dirEntries, filesError, loadingDirs, loadDirectory]);

  const hasActiveBuffer = Boolean(activeFile && drafts[activeFile]);

  // Load activeFile once known and editor is shown (never loops on a failed path)
  useEffect(() => {
    if (!visible || !showSource || !activeFile) return;
    if (
      !hasActiveBuffer &&
      fileLoadingPath !== activeFile &&
      nonTextFile?.path !== activeFile &&
      fileLoadFailure?.path !== activeFile
    ) {
      void openFile(activeFile);
    }
  }, [
    visible,
    showSource,
    activeFile,
    hasActiveBuffer,
    scopeKey,
    fileLoadingPath,
    nonTextFile,
    fileLoadFailure,
    openFile,
  ]);

  // If a draft was restored from out-of-mount storage on mount/scope-switch, silently check baseline
  useEffect(() => {
    if (!visible || !showSource || !activeFile) return;
    if (!draftsRef.current[activeFile]) return;
    const key = `${scopeKey}:${activeFile}`;
    if (mountRevalidatedKeyRef.current === key) return;
    mountRevalidatedKeyRef.current = key;
    void revalidateLoadedFile(activeFile);
  }, [visible, showSource, activeFile, scopeKey, revalidateLoadedFile]);

  // Revalidate gently when returning from hidden tab/node (idle/hibernation/node switch)
  useEffect(() => {
    const becameVisible = visible && !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!becameVisible) return;
    if (pendingPaperChangedRef.current) {
      pendingPaperChangedRef.current = false;
      for (const path of Object.keys(draftsRef.current)) {
        void revalidateLoadedFile(path, { bustEtag: true, markPdfOutdatedOnChange: true });
      }
    } else if (showSource && activeFile && draftsRef.current[activeFile]) {
      void revalidateLoadedFile(activeFile);
    }
    if (showSource || showPdf) {
      void loadDirectory('');
    }
  }, [visible, showSource, showPdf, activeFile, revalidateLoadedFile, loadDirectory]);

  // Also revalidate active file on window focus (catches external Agent edits cleanly)
  useEffect(() => {
    if (!visible || !showSource || !activeFile || typeof window === 'undefined') return;
    const onFocus = () => {
      if (draftsRef.current[activeFile]) {
        void revalidateLoadedFile(activeFile);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [visible, showSource, activeFile, revalidateLoadedFile]);

  // Listen to `muho:paper-changed` (e.g. history restore) scoped by missionId + nodeId
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPaperChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ missionId?: unknown; nodeId?: unknown }>).detail;
      if (!detail || detail.missionId !== missionId || detail.nodeId !== nodeId) {
        return;
      }
      editEpochRef.current += 1;
      if (latestCompileBuildRef.current || displayedPdfRef.current) {
        setPdfOutdated(true);
      }
      if (!visibleRef.current) {
        pendingPaperChangedRef.current = true;
        return;
      }
      pendingPaperChangedRef.current = false;
      for (const path of Object.keys(draftsRef.current)) {
        void revalidateLoadedFile(path, { bustEtag: true, markPdfOutdatedOnChange: true });
      }
      if (dirEntriesRef.current[''] || showSourceRef.current || showPdfRef.current) {
        void loadDirectory('');
      }
    };
    window.addEventListener('muho:paper-changed', onPaperChanged);
    return () => window.removeEventListener('muho:paper-changed', onPaperChanged);
  }, [missionId, nodeId, revalidateLoadedFile, loadDirectory]);

  // Restore last compile on first visible enter for this generation.
  // Only marks `loadedCompileGenRef` AFTER completion so cancellation on hide retries cleanly.
  useEffect(() => {
    if (!visible) return;
    if (!showSource && !showPdf) return;
    if (loadedCompileGenRef.current === generation) return;

    compileRestoreAbortRef.current?.abort();
    const ctrl = new AbortController();
    compileRestoreAbortRef.current = ctrl;
    const startedScope = scopeKeyRef.current;
    const restoreSeq = compileSeqRef.current;
    setCompileRestoring(true);

    void (async () => {
      try {
        const result = await getLastCompile(missionId, generation, ctrl.signal);
        if (
          ctrl.signal.aborted ||
          scopeKeyRef.current !== startedScope ||
          compileSeqRef.current !== restoreSeq
        ) {
          return;
        }
        loadedCompileGenRef.current = generation;
        if (!result) return;
        setLatestDiagnostics(result.diagnostics);
        setLatestLog(result.log);
        if (result.rootDoc) {
          setSelectedRootDoc((prev) => prev ?? result.rootDoc);
        }
        if (result.success && result.revision) {
          setLatestCompileBuild(result);
          setCompileFailed(false);
        } else {
          setCompileFailed(true);
        }
      } catch {
        // Non-fatal on initial restore; leave loadedCompileGenRef unset so re-entering visible retries
      } finally {
        if (compileRestoreAbortRef.current === ctrl) {
          compileRestoreAbortRef.current = null;
          setCompileRestoring(false);
        }
      }
    })();

    return () => {
      ctrl.abort();
      if (compileRestoreAbortRef.current === ctrl) {
        compileRestoreAbortRef.current = null;
        setCompileRestoring(false);
      }
    };
  }, [visible, showSource, showPdf, missionId, generation]);

  // Fetch PDF binary lazily ONLY when PDF pane is visible and target revision is not yet displayed
  const loadPdfForBuild = useCallback(
    async (build: PaperCompileResult) => {
      if (!build.revision) return;
      pdfAbortRef.current?.abort();
      const ctrl = new AbortController();
      pdfAbortRef.current = ctrl;
      const startedScope = scopeKeyRef.current;
      const fetchSeq = ++pdfFetchSeqRef.current;
      loadingPdfRevisionRef.current = build.revision;
      setPdfLoading(true);
      setPdfErrorState(null);
      try {
        const bytes = await fetchCompiledPdf(
          missionId,
          { revision: build.revision, generation },
          ctrl.signal,
        );
        if (
          ctrl.signal.aborted ||
          scopeKeyRef.current !== startedScope ||
          pdfFetchSeqRef.current !== fetchSeq
        ) {
          return;
        }
        setPendingPdfAsset({ build, bytes });
      } catch (err) {
        if (
          ctrl.signal.aborted ||
          scopeKeyRef.current !== startedScope ||
          pdfFetchSeqRef.current !== fetchSeq
        ) {
          return;
        }
        setPendingPdfAsset(null);
        setPdfErrorState({
          revision: build.revision,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (pdfAbortRef.current === ctrl) {
          pdfAbortRef.current = null;
          loadingPdfRevisionRef.current = null;
          setPdfLoading(false);
        }
      }
    },
    [generation, missionId],
  );

  useEffect(() => {
    if (!visible || !showPdf) {
      if (pdfAbortRef.current) {
        pdfAbortRef.current.abort();
        pdfAbortRef.current = null;
        loadingPdfRevisionRef.current = null;
        setPdfLoading(false);
      }
      return;
    }
    const target = latestCompileBuild;
    if (!target?.revision) return;
    if (displayedPdf?.build.revision === target.revision) return;
    if (pendingPdfAsset?.build.revision === target.revision) return;
    if (loadingPdfRevisionRef.current === target.revision) return;
    if (pdfErrorState?.revision === target.revision) return;
    void loadPdfForBuild(target);
  }, [
    visible,
    showPdf,
    latestCompileBuild,
    displayedPdf?.build.revision,
    pendingPdfAsset?.build.revision,
    pdfErrorState?.revision,
    loadPdfForBuild,
  ]);

  const handlePdfDecoded = useCallback((asset: PaperPdfAsset) => {
    setDisplayedPdf(asset);
    setPendingPdfAsset((cur) => (cur?.bytes === asset.bytes ? null : cur));
    setPdfErrorState((cur) => (cur?.revision === asset.build.revision ? null : cur));
  }, []);

  const handlePdfDecodeError = useCallback((revision: string, message: string) => {
    setPendingPdfAsset((cur) => (cur?.build.revision === revision ? null : cur));
    setPdfErrorState({ revision, message });
  }, []);

  // Save a specific file buffer using daemonApi.writeMissionFile (with expectedMtimeMs version check)
  // Coalesces concurrent saves per file so rapid shortcuts never issue duplicate writes.
  const saveBuffer = useCallback(
    async (targetPath: string, options?: { force?: boolean }): Promise<boolean> => {
      const cleanPath = normalizeRelPath(targetPath);
      if (!cleanPath) return true;

      const existingInFlight = inFlightSavesRef.current.get(cleanPath);
      if (existingInFlight) {
        const curBuf = draftsRef.current[cleanPath];
        const contentChanged = Boolean(curBuf && curBuf.content !== existingInFlight.savingContent);
        const upgradingForce = Boolean(options?.force && !existingInFlight.force);
        if (!contentChanged && !upgradingForce) {
          return existingInFlight.promise;
        }
        existingInFlight.needsFollowUp = true;
        if (options?.force) {
          existingInFlight.followUpForce = true;
        }
        if (!existingInFlight.followUpPromise) {
          existingInFlight.followUpPromise = new Promise<boolean>((resolve) => {
            existingInFlight.resolveFollowUp = resolve;
          });
        }
        return existingInFlight.followUpPromise;
      }

      const buf = draftsRef.current[cleanPath];
      if (!buf) return true;
      if (!options?.force && buf.content === buf.baseContent) {
        return true;
      }

      const startedScope = scopeKeyRef.current;
      const contentToSave = buf.content;
      const force = Boolean(options?.force);
      const expectedMtimeMs = !force && buf.baseMtimeMs > 0 ? buf.baseMtimeMs : undefined;

      fileMutationSeqRef.current.set(
        cleanPath,
        (fileMutationSeqRef.current.get(cleanPath) ?? 0) + 1,
      );

      setSaveState('saving');
      setSaveErrorMsg(null);

      const entry: InFlightSaveEntry = {
        promise: Promise.resolve(false),
        savingContent: contentToSave,
        force,
        needsFollowUp: false,
        followUpForce: false,
        followUpPromise: null,
        resolveFollowUp: null,
      };

      const runPromise = (async (): Promise<boolean> => {
        try {
          const saved = await daemonApi.writeMissionFile(
            missionId,
            scope,
            cleanPath,
            contentToSave,
            {
              expectedMtimeMs,
              force: force || undefined,
            },
          );
          if (scopeKeyRef.current !== startedScope) {
            return true;
          }
          fileMutationSeqRef.current.set(
            cleanPath,
            (fileMutationSeqRef.current.get(cleanPath) ?? 0) + 1,
          );
          let stillDirty = false;
          updateDrafts((prev) => {
            const cur = prev[cleanPath];
            if (!cur) return prev;
            const nextBuf: PaperDraftBuffer = {
              ...cur,
              // Preserve cur.content in case user continued typing while save was in flight
              baseContent: contentToSave,
              baseMtimeMs: saved.mtimeMs,
              etag: saved.etag,
              size: saved.size,
              externalConflict: null,
            };
            stillDirty = nextBuf.content !== nextBuf.baseContent;
            return {
              ...prev,
              [cleanPath]: nextBuf,
            };
          });
          setShowConflictDiff(false);
          if (latestCompileBuildRef.current || displayedPdfRef.current) {
            setPdfOutdated(true);
          }
          if (!stillDirty) {
            setSaveState('saved');
            if (savedBadgeTimerRef.current !== null) {
              window.clearTimeout(savedBadgeTimerRef.current);
            }
            savedBadgeTimerRef.current = window.setTimeout(() => {
              savedBadgeTimerRef.current = null;
              setSaveState((cur) => (cur === 'saved' ? 'idle' : cur));
            }, 1600);
          } else {
            setSaveState('idle');
          }
          return true;
        } catch (err) {
          if (scopeKeyRef.current !== startedScope) {
            return false;
          }
          setSaveState('idle');
          const kind = extractErrorKind(err);
          const message = err instanceof Error ? err.message : String(err);
          if (kind === 'conflict') {
            let diskContent: string | undefined;
            let diskMtimeMs = (err as { mtimeMs?: number }).mtimeMs;
            let diskSize = (err as { size?: number }).size;
            try {
              const latest = await daemonApi.readMissionFile(missionId, scope, cleanPath);
              if (scopeKeyRef.current === startedScope && latest.status === 'ok') {
                diskContent = latest.content ?? '';
                diskMtimeMs = latest.mtimeMs;
                diskSize = latest.size;
              }
            } catch {
              // Keep conflict banner even if disk read fails
            }
            if (scopeKeyRef.current === startedScope) {
              updateDrafts((prev) => {
                const cur = prev[cleanPath];
                if (!cur) return prev;
                return {
                  ...prev,
                  [cleanPath]: {
                    ...cur,
                    externalConflict: {
                      diskMtimeMs,
                      diskSize,
                      diskContent,
                      message,
                    },
                  },
                };
              });
            }
            return false;
          }
          setSaveErrorMsg(message);
          return false;
        } finally {
          if (inFlightSavesRef.current.get(cleanPath) === entry) {
            inFlightSavesRef.current.delete(cleanPath);
          }
        }
      })();

      entry.promise = runPromise;
      inFlightSavesRef.current.set(cleanPath, entry);

      const ok = await runPromise;
      if (entry.resolveFollowUp) {
        if (scopeKeyRef.current !== startedScope) {
          entry.resolveFollowUp(false);
        } else if (ok || entry.followUpForce) {
          const followUpOk = await saveBuffer(cleanPath, { force: entry.followUpForce });
          entry.resolveFollowUp(followUpOk);
        } else {
          entry.resolveFollowUp(false);
        }
      }
      return ok;
    },
    [missionId, scope, updateDrafts],
  );

  const handleSaveActive = useCallback(
    (force?: boolean) => {
      if (!activeFile || isComposing) return;
      void saveBuffer(activeFile, { force });
    },
    [activeFile, isComposing, saveBuffer],
  );

  // Trigger compilation (saves clean non-conflicted dirty drafts first for local compile)
  const handleCompile = useCallback(
    async (overrideSource?: PaperCompileSource) => {
      const targetSource = overrideSource ?? compileSource;
      if (overrideSource && overrideSource !== compileSource) {
        setCompileSource(overrideSource);
      }

      const targetRoot =
        selectedRootDoc ??
        (propRootDoc ? normalizeRelPath(propRootDoc) : null) ??
        (activeFile?.toLowerCase().endsWith('.tex') ? activeFile : null) ??
        detectRootTexDoc(dirEntries[''] ?? [], propRootDoc);

      if (!targetRoot) {
        setCompileError(t('未找到可编译的 .tex 主文档'));
        setDiagnosticsOpen(true);
        return;
      }

      const startedScope = scopeKeyRef.current;
      const compileSeq = ++compileSeqRef.current;
      compileRestoreAbortRef.current?.abort();
      compileAbortRef.current?.abort();
      loadedCompileGenRef.current = generation;

      // For local compile, flush dirty buffers safely (aborting on any 409 conflict!)
      if (targetSource === 'local') {
        const allBuffers = Object.values(draftsRef.current);
        const conflicted = allBuffers.find((b) => b.externalConflict);
        if (conflicted) {
          setActiveFile(conflicted.path);
          setCompileError(t('存在未保存冲突，请先处理冲突后再编译'));
          setDiagnosticsOpen(true);
          return;
        }
        for (const buf of allBuffers) {
          if (buf.content !== buf.baseContent) {
            const ok = await saveBuffer(buf.path);
            if (
              !ok ||
              scopeKeyRef.current !== startedScope ||
              compileSeqRef.current !== compileSeq
            ) {
              if (!ok && scopeKeyRef.current === startedScope) {
                setActiveFile(buf.path);
              }
              return;
            }
          }
        }
      }

      const ctrl = new AbortController();
      compileAbortRef.current = ctrl;
      const compileStartEpoch = editEpochRef.current;
      setCompiling(true);
      setCompileError(null);
      setLocalCompilerMissing(false);

      try {
        const result = await triggerCompile(
          missionId,
          {
            source: targetSource,
            rootDoc: targetRoot,
            generation,
          },
          ctrl.signal,
        );
        if (
          ctrl.signal.aborted ||
          scopeKeyRef.current !== startedScope ||
          compileSeqRef.current !== compileSeq
        ) {
          return;
        }

        setLatestDiagnostics(result.diagnostics);
        setLatestLog(result.log);

        if (result.success && result.revision) {
          const editedDuringCompile =
            editEpochRef.current !== compileStartEpoch ||
            Object.values(draftsRef.current).some((b) => b.content !== b.baseContent);
          setLatestCompileBuild(result);
          setCompileFailed(false);
          setPdfOutdated(editedDuringCompile);
          setPdfErrorState(null);
          if (result.diagnostics.length === 0) {
            setDiagnosticsOpen(false);
          }
        } else {
          // Keep displayedPdf & latestCompileBuild intact!
          setCompileFailed(true);
          setDiagnosticsOpen(true);
        }
      } catch (err) {
        if (
          ctrl.signal.aborted ||
          scopeKeyRef.current !== startedScope ||
          compileSeqRef.current !== compileSeq
        ) {
          return;
        }
        setCompileFailed(true);
        if (targetSource === 'local' && isLocalCompilerMissingError(err)) {
          setLocalCompilerMissing(true);
          setCompileError(err instanceof Error ? err.message : String(err));
        } else {
          const msg =
            err instanceof PaperApiError || err instanceof Error ? err.message : String(err);
          setCompileError(msg);
          setDiagnosticsOpen(true);
        }
      } finally {
        if (compileSeqRef.current === compileSeq && scopeKeyRef.current === startedScope) {
          setCompiling(false);
        }
      }
    },
    [
      activeFile,
      compileSource,
      dirEntries,
      generation,
      missionId,
      propRootDoc,
      saveBuffer,
      selectedRootDoc,
      t,
    ],
  );

  // SyncTeX forward jump (Source -> PDF) — targets currently displayed revision when available
  const handleForwardSync = useCallback(
    async (lineOverride?: number) => {
      const targetBuild =
        displayedPdfRef.current?.build ??
        (pdfErrorState?.revision === latestCompileBuildRef.current?.revision
          ? null
          : latestCompileBuildRef.current);
      if (!activeFile || !targetBuild?.revision) {
        flashSyncToast(t('无 SyncTeX 定位数据'));
        return;
      }
      const targetLine = lineOverride ?? cursor.line;
      try {
        const res = await synctexForward(missionId, {
          revision: targetBuild.revision,
          file: activeFile,
          line: targetLine,
          generation,
        });
        if (mode === 'source') {
          setMode('split');
        }
        setHasActivatedPdf(true);
        setPdfHighlight((prev) => ({
          page: res.page,
          x: res.x,
          y: res.y,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : t('未找到对应的 PDF 位置');
        flashSyncToast(msg);
      }
    },
    [activeFile, cursor.line, flashSyncToast, generation, missionId, mode, pdfErrorState?.revision, t],
  );

  // SyncTeX inverse jump (PDF -> Source) — ALWAYS uses the revision of the actually displayed PDF
  const handleReverseSync = useCallback(
    async (point: { page: number; x: number; y: number; revision?: string }) => {
      const displayedBuild = displayedPdfRef.current?.build ?? null;
      const targetRevision = point.revision ?? displayedBuild?.revision;
      if (!targetRevision) return;
      try {
        const res = await synctexInverse(missionId, {
          revision: targetRevision,
          page: point.page,
          x: point.x,
          y: point.y,
          generation,
        });
        const targetFile = res.file || displayedBuild?.rootDoc || selectedRootDoc;
        if (!targetFile) {
          flashSyncToast(t('未找到对应的源码位置'));
          return;
        }
        if (mode === 'pdf' || mode === 'terminal-pdf') {
          setMode('split');
        }
        await openFile(targetFile, { line: res.line });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        flashSyncToast(t('反查源码失败：{0}', msg));
      }
    },
    [flashSyncToast, generation, missionId, mode, openFile, selectedRootDoc, t],
  );

  // Jump to diagnostic file & line
  const handleJumpToDiagnostic = useCallback(
    (diag: PaperDiagnostic) => {
      if (!showSource) {
        setMode('split');
      }
      void openFile(diag.file, { line: diag.line });
    },
    [openFile, showSource],
  );

  // Active file buffer & derived metadata
  const activeBuffer = activeFile ? drafts[activeFile] ?? null : null;
  const activeIsDirty = Boolean(
    activeBuffer && activeBuffer.content !== activeBuffer.baseContent,
  );

  const dirtyFilesSet = useMemo(() => {
    const set = new Set<string>();
    for (const [path, buf] of Object.entries(drafts)) {
      if (buf.content !== buf.baseContent) set.add(path);
    }
    return set;
  }, [drafts]);

  const errorFilesSet = useMemo(() => {
    const set = new Set<string>();
    for (const diag of latestDiagnostics) {
      set.add(normalizeRelPath(diag.file));
    }
    return set;
  }, [latestDiagnostics]);

  const activeErrorLines = useMemo(() => {
    if (!activeFile) return undefined;
    const lines = latestDiagnostics
      .filter((d) => normalizeRelPath(d.file) === activeFile)
      .map((d) => d.line);
    return lines.length > 0 ? lines : undefined;
  }, [activeFile, latestDiagnostics]);

  const outlineItems = useMemo(() => {
    if (!activeFile || !activeBuffer) return [];
    return parseLatexOutline(activeBuffer.content, activeFile);
  }, [activeBuffer, activeFile]);

  const includeItems = useMemo(() => {
    if (!activeFile || !activeBuffer) return [];
    return parseLatexIncludes(activeBuffer.content, activeFile);
  }, [activeBuffer, activeFile]);

  const handleEditorChange = useCallback(
    (nextVal: string) => {
      if (!activeFile) return;
      editEpochRef.current += 1;
      updateDrafts((prev) => {
        const cur = prev[activeFile];
        if (!cur) return prev;
        return {
          ...prev,
          [activeFile]: {
            ...cur,
            content: nextVal,
          },
        };
      });
      setSaveErrorMsg(null);
      if (saveState === 'saved') setSaveState('idle');
      if (latestCompileBuildRef.current || displayedPdfRef.current) setPdfOutdated(true);
    },
    [activeFile, saveState, updateDrafts],
  );

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      const clean = normalizeRelPath(dirPath);
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(clean)) {
          next.delete(clean);
        } else {
          next.add(clean);
          if (!dirEntries[clean]) {
            void loadDirectory(clean);
          }
        }
        return next;
      });
    },
    [dirEntries, loadDirectory],
  );

  const handleRefreshFiles = useCallback(() => {
    void loadDirectory('');
    for (const dir of expandedDirs) {
      void loadDirectory(dir);
    }
  }, [expandedDirs, loadDirectory]);

  // Pointer-capture split resizer (horizontal on desktop, vertical on narrow screens)
  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const stage = stageRef.current;
      if (!stage) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraggingSplit(true);

      const rect = stage.getBoundingClientRect();
      const onMove = (ev: PointerEvent) => {
        if (isNarrow) {
          if (rect.height <= 0) return;
          setSplitRatio(clampSplitRatio((ev.clientY - rect.top) / rect.height));
        } else {
          if (rect.width <= 0) return;
          setSplitRatio(clampSplitRatio((ev.clientX - rect.left) / rect.width));
        }
      };
      const onUp = () => {
        setDraggingSplit(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [isNarrow],
  );

  // Guard unrelated global shortcuts (App.tsx 1-4/i/m, browser Cmd+S/Cmd+F/etc.)
  // Skips events already handled (e.g. CodeMirror Cmd+S) or originating from portals/modals.
  const handleWorkspaceKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const targetNode = e.target instanceof globalThis.Node ? e.target : null;
      const targetEl =
        targetNode instanceof HTMLElement ? targetNode : targetNode?.parentElement ?? null;
      const insideRoot = Boolean(targetNode && rootRef.current?.contains(targetNode));
      const insideTerminal = Boolean(targetEl?.closest('.xterm'));
      const insideDialog = Boolean(
        targetEl?.closest('[role="dialog"], [aria-modal="true"], [role="alertdialog"]'),
      );

      if (
        shouldSkipWorkspaceShortcut({
          defaultPrevented: e.defaultPrevented,
          isComposing: Boolean(e.nativeEvent?.isComposing) || isComposing,
          insideRoot,
          insideTerminal,
          insideDialog,
        })
      ) {
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      const lowerKey = e.key.toLowerCase();

      if (mod && !e.altKey && !e.shiftKey && lowerKey === 's') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          handleSaveActive();
        }
        return;
      }

      if (mod && !e.altKey && !e.shiftKey && e.key === 'Enter' && (showSource || showPdf)) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          void handleCompile();
        }
        return;
      }

      if (mod && !e.altKey && lowerKey === 'f' && showSource) {
        e.preventDefault();
        e.stopPropagation();
        setOpenSearchNonce((n) => n + 1);
        return;
      }

      if (e.key === 'Escape') {
        if (editorMenuOpen || sourceMenuOpen) {
          e.stopPropagation();
          setEditorMenuOpen(false);
          setSourceMenuOpen(false);
          return;
        }
        if (diagnosticsOpen) {
          e.stopPropagation();
          setDiagnosticsOpen(false);
          return;
        }
        if (isNarrow && sidebarOpen) {
          e.stopPropagation();
          setSidebarOpen(false);
          return;
        }
      }

      // Prevent App.tsx bare single-key shortcuts (1-4, i, m) from firing while interacting with PDF/outline/toolbar
      if (!mod && !e.altKey && /^[1-4im]$/i.test(e.key)) {
        const tag = targetEl?.tagName;
        const isTyping =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          Boolean(targetEl?.isContentEditable);
        if (!isTyping) {
          e.stopPropagation();
        }
      }
    },
    [
      diagnosticsOpen,
      editorMenuOpen,
      handleCompile,
      handleSaveActive,
      isComposing,
      isNarrow,
      showPdf,
      showSource,
      sidebarOpen,
      sourceMenuOpen,
    ],
  );

  const downloadFilename = useMemo(() => {
    const base = basenameRelPath(
      displayedPdf?.build.rootDoc ??
        latestCompileBuild?.rootDoc ??
        selectedRootDoc ??
        propRootDoc ??
        'paper.tex',
    );
    return base.replace(/\.tex$/i, '') + '.pdf';
  }, [displayedPdf?.build.rootDoc, latestCompileBuild?.rootDoc, propRootDoc, selectedRootDoc]);

  const hasDirtyDrafts = dirtyFilesSet.size > 0;
  const hasSynctexRevision = Boolean(
    displayedPdf?.build.revision ??
      (pdfErrorState?.revision === latestCompileBuild?.revision
        ? null
        : latestCompileBuild?.revision),
  );

  const leftPaneVisible = showTerminal || showSource;
  const leftPaneStyle: React.CSSProperties | undefined = isSplitMode
    ? isNarrow
      ? { height: `${Math.round(splitRatio * 1000) / 10}%` }
      : { width: `${Math.round(splitRatio * 1000) / 10}%` }
    : leftPaneVisible
      ? { flex: '1 1 0%' }
      : undefined;

  const rightPaneStyle: React.CSSProperties | undefined = isSplitMode
    ? { flex: '1 1 0%' }
    : showPdf
      ? { flex: '1 1 0%' }
      : undefined;

  const modeMeta: Record<
    PaperViewMode,
    { label: string; icon: React.ReactNode }
  > = {
    terminal: {
      label: t('终端'),
      icon: <TerminalIcon className="h-3.5 w-3.5 shrink-0" />,
    },
    source: {
      label: t('源码'),
      icon: <FileCode2 className="h-3.5 w-3.5 shrink-0" />,
    },
    split: {
      label: t('分栏'),
      icon: <Columns2 className="h-3.5 w-3.5 shrink-0" />,
    },
    'terminal-pdf': {
      label: t('终端+PDF'),
      icon: <SplitSquareHorizontal className="h-3.5 w-3.5 shrink-0" />,
    },
    pdf: {
      label: t('预览'),
      icon: <FileText className="h-3.5 w-3.5 shrink-0" />,
    },
  };

  return (
    <div
      ref={rootRef}
      data-testid="muho-paper-workspace"
      data-mode={mode}
      data-dirty={hasDirtyDrafts ? 'true' : undefined}
      onKeyDown={handleWorkspaceKeyDown}
      className="muho-paper-root"
    >
      {/* Top workspace toolbar */}
      <header className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-hairline bg-canvas px-2 sm:gap-2 sm:px-2.5">
        {/* Left: Sidebar toggle + Mode Switcher */}
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar sm:gap-1.5">
          {showSidebarControl && (
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? t('收起侧栏') : t('展开侧栏')}
              aria-label={sidebarOpen ? t('收起侧栏') : t('展开侧栏')}
              aria-pressed={sidebarOpen}
              className={`muho-paper-icon-btn h-7 w-7 shrink-0 ${sidebarOpen ? 'is-active' : ''}`}
            >
              {sidebarOpen ? (
                <PanelLeftClose className="h-3.5 w-3.5" />
              ) : (
                <PanelLeftOpen className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          <div
            role="tablist"
            aria-label={t('文件与大纲')}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-elevated/75 p-0.5"
          >
            {MODE_ORDER.map((m) => {
              const active = mode === m;
              const meta = modeMeta[m];
              return (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={meta.label}
                  onClick={() => setMode(m)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-md ${
                    isCompactTopBar ? 'px-1.5' : 'px-2'
                  } text-[12px] font-medium transition-all ${
                    active
                      ? 'bg-canvas text-primary shadow-xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  {meta.icon}
                  {!isCompactTopBar && <span className="whitespace-nowrap">{meta.label}</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Compile control + reserved Sync actions slot */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {(showSource || showPdf) && (
            <div className="flex items-center gap-1">
              {/* Diagnostic pill */}
              {(latestDiagnostics.length > 0 || compileError) && (
                <button
                  type="button"
                  onClick={() => setDiagnosticsOpen((v) => !v)}
                  title={t('编译诊断')}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-500/25 bg-rose-500/10 px-1.5 text-[11.5px] font-medium text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-400"
                >
                  <AlertCircle className="h-3.5 w-3.5" />
                  <span className="tabular-nums">
                    {latestDiagnostics.length || '!'}
                  </span>
                </button>
              )}

              {/* Forward SyncTeX button */}
              {showSource && hasSynctexRevision && !isUltraCompact && (
                <button
                  type="button"
                  onClick={() => void handleForwardSync()}
                  title={t('跳转到 PDF 对应位置')}
                  aria-label={t('跳转到 PDF 对应位置')}
                  className="muho-paper-icon-btn h-7 w-7 border border-hairline bg-canvas"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                </button>
              )}

              {/* Split Compile + Source selector */}
              <div
                ref={sourceMenuRef}
                className="relative inline-flex h-7 items-center rounded-lg border border-hairline bg-canvas"
              >
                <button
                  type="button"
                  disabled={compiling}
                  onClick={() => void handleCompile()}
                  title={`${t('编译')} (${compileSource === 'local' ? t('本地') : t('云端已同步')}) · ⌘↵`}
                  className={`inline-flex h-full items-center gap-1.5 rounded-l-[7px] ${
                    isUltraCompact ? 'px-2' : 'px-2.5'
                  } text-[12px] font-medium text-primary transition-colors hover:bg-elevated disabled:opacity-55`}
                >
                  {compiling ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-secondary" />
                  ) : (
                    <Play className="h-3 w-3 text-secondary" />
                  )}
                  {!isUltraCompact && (
                    <span className="whitespace-nowrap">
                      {compiling ? t('编译中…') : t('编译')}
                    </span>
                  )}
                </button>
                <span className="h-3.5 w-px bg-hairline" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setSourceMenuOpen((v) => !v)}
                  title={t('选择编译来源')}
                  aria-label={t('选择编译来源')}
                  aria-expanded={sourceMenuOpen}
                  className="inline-flex h-full items-center gap-0.5 rounded-r-[7px] px-1.5 text-[11px] text-secondary transition-colors hover:bg-elevated hover:text-primary"
                >
                  {compileSource === 'cloud' ? (
                    <Cloud className="h-3 w-3" />
                  ) : (
                    <Cpu className="h-3 w-3" />
                  )}
                  {!isCompactTopBar && (
                    <span className="whitespace-nowrap">
                      {compileSource === 'cloud' ? t('云端') : t('本地')}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </button>

                {sourceMenuOpen && (
                  <div className="muho-paper-popover right-0 top-full mt-1.5 w-60 py-1">
                    <button
                      type="button"
                      onClick={() => {
                        setCompileSource('local');
                        setSourceMenuOpen(false);
                      }}
                      className={`muho-paper-menu-item flex-col items-start gap-0.5 ${
                        compileSource === 'local' ? 'is-active' : ''
                      }`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-primary">
                          <Cpu className="h-3.5 w-3.5" />
                          {t('本地编译')}
                        </span>
                        {compileSource === 'local' && <Check className="h-3.5 w-3.5" />}
                      </div>
                      <span className="pl-5 text-[11px] text-muted">
                        {t('本地编译器（快速、含本地草稿）')}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCompileSource('cloud');
                        setSourceMenuOpen(false);
                      }}
                      className={`muho-paper-menu-item flex-col items-start gap-0.5 ${
                        compileSource === 'cloud' ? 'is-active' : ''
                      }`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-primary">
                          <Cloud className="h-3.5 w-3.5" />
                          {t('云端已同步')}
                        </span>
                        {compileSource === 'cloud' && <Check className="h-3.5 w-3.5" />}
                      </div>
                      <span className="pl-5 text-[11px] text-muted">
                        {t('云端编译（仅渲染已同步远端稿）')}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {actions && (
            <>
              {(showSource || showPdf) && (
                <div className="mx-0.5 h-4 w-px shrink-0 bg-hairline" aria-hidden="true" />
              )}
              <div
                data-testid="muho-paper-actions"
                className="flex shrink-0 items-center gap-1.5"
              >
                {actions}
              </div>
            </>
          )}
        </div>
      </header>

      {/* Main workspace body */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar (inline on desktop, overlay drawer on narrow screens) */}
        {showSidebarControl && sidebarOpen && !isNarrow && (
          <div className="h-full w-52 shrink-0 lg:w-56">
            <PaperSidebar
              tab={sidebarTab}
              onTabChange={setSidebarTab}
              dirEntries={dirEntries}
              expandedDirs={expandedDirs}
              loadingDirs={loadingDirs}
              filesError={filesError}
              activeFile={activeFile}
              rootDoc={selectedRootDoc}
              dirtyFiles={dirtyFilesSet}
              errorFiles={errorFilesSet}
              showBuildArtifacts={showBuildArtifacts}
              onToggleBuildArtifacts={() => setShowBuildArtifacts((v) => !v)}
              onRefreshFiles={handleRefreshFiles}
              onToggleDir={handleToggleDir}
              onSelectFile={(path) => {
                if (!showSource) setMode('split');
                void openFile(path);
              }}
              onSetRootDoc={(path) => setSelectedRootDoc(path)}
              outlineItems={outlineItems}
              includeItems={includeItems}
              cursorLine={cursor.line}
              onSelectOutlineLine={(line) => {
                if (!showSource) setMode('split');
                setHighlightTarget((prev) => ({
                  line,
                  nonce: (prev?.nonce ?? 0) + 1,
                }));
              }}
            />
          </div>
        )}

        {/* Narrow-screen overlay drawer */}
        {showSidebarControl && sidebarOpen && isNarrow && (
          <div className="absolute inset-0 z-20 flex">
            <div className="h-full w-60 max-w-[78%] bg-canvas shadow-xl">
              <PaperSidebar
                tab={sidebarTab}
                onTabChange={setSidebarTab}
                dirEntries={dirEntries}
                expandedDirs={expandedDirs}
                loadingDirs={loadingDirs}
                filesError={filesError}
                activeFile={activeFile}
                rootDoc={selectedRootDoc}
                dirtyFiles={dirtyFilesSet}
                errorFiles={errorFilesSet}
                showBuildArtifacts={showBuildArtifacts}
                onToggleBuildArtifacts={() => setShowBuildArtifacts((v) => !v)}
                onRefreshFiles={handleRefreshFiles}
                onToggleDir={handleToggleDir}
                onSelectFile={(path) => {
                  if (!showSource) setMode('split');
                  void openFile(path);
                  setSidebarOpen(false);
                }}
                onSetRootDoc={(path) => setSelectedRootDoc(path)}
                outlineItems={outlineItems}
                includeItems={includeItems}
                cursorLine={cursor.line}
                onSelectOutlineLine={(line) => {
                  if (!showSource) setMode('split');
                  setHighlightTarget((prev) => ({
                    line,
                    nonce: (prev?.nonce ?? 0) + 1,
                  }));
                  setSidebarOpen(false);
                }}
              />
            </div>
            <button
              type="button"
              aria-label={t('收起侧栏')}
              onClick={() => setSidebarOpen(false)}
              className="flex-1 bg-black/25 backdrop-blur-[1px]"
            />
          </div>
        )}

        {/* Resizable Pane Stage */}
        <div
          ref={stageRef}
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            isNarrow ? 'flex-col' : 'flex-row'
          } ${draggingSplit ? 'select-none' : ''}`}
        >
          {/* Primary Pane: houses persistent terminal + LaTeX source editor */}
          <div
            className={
              leftPaneVisible ? 'flex min-h-0 min-w-0 flex-col overflow-hidden' : 'hidden'
            }
            style={leftPaneStyle}
          >
            {/* Kept-alive Terminal Host (NEVER unmounted!) */}
            <div
              data-testid="muho-paper-terminal-host"
              className={`muho-paper-terminal-host ${showTerminal ? 'flex flex-col' : 'is-hidden'}`}
            >
              {children}
            </div>

            {/* Source Editor Pane */}
            {showSource && (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
                {/* Editor sub-header matching desk.png */}
                <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-canvas px-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="truncate text-[12.5px] font-medium text-primary">
                      {activeFile ?? t('源码')}
                    </span>
                    {activeIsDirty && (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                        title={t('有未保存修改')}
                      />
                    )}
                    {saveState === 'saving' && (
                      <span className="text-[11px] text-muted">{t('保存中…')}</span>
                    )}
                    {saveState === 'saved' && !activeIsDirty && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                        <Check className="h-3 w-3" />
                        {t('已保存')}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {activeIsDirty && (
                      <button
                        type="button"
                        disabled={saveState === 'saving'}
                        onClick={() => handleSaveActive()}
                        title={`${t('保存')} (⌘S)`}
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-elevated px-2 text-[11.5px] font-medium text-primary transition-colors hover:bg-subtle disabled:opacity-50"
                      >
                        <Save className="h-3 w-3" />
                        <span>{t('保存')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={!activeBuffer}
                      onClick={() => setOpenSearchNonce((n) => n + 1)}
                      title={`${t('在文件中查找')} (⌘F)`}
                      aria-label={t('在文件中查找')}
                      className="muho-paper-icon-btn h-6 w-6 disabled:opacity-35"
                    >
                      <Search className="h-3.5 w-3.5" />
                    </button>

                    <div ref={editorMenuRef} className="relative">
                      <button
                        type="button"
                        onClick={() => setEditorMenuOpen((v) => !v)}
                        title={t('更多操作')}
                        aria-label={t('更多操作')}
                        className="muho-paper-icon-btn h-6 w-6"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
                      {editorMenuOpen && (
                        <div className="muho-paper-popover right-0 top-full mt-1 w-44 py-1">
                          <button
                            type="button"
                            onClick={() => {
                              setSoftWrap((v) => !v);
                              setEditorMenuOpen(false);
                            }}
                            className={`muho-paper-menu-item justify-between ${
                              softWrap ? 'is-active' : ''
                            }`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <WrapText className="h-3.5 w-3.5" />
                              {t('自动换行')}
                            </span>
                            {softWrap && <Check className="h-3 w-3" />}
                          </button>
                          {activeFile && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditorMenuOpen(false);
                                void openFile(activeFile, { forceReloadFromDisk: true });
                              }}
                              className="muho-paper-menu-item"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              <span>{t('从磁盘重新加载')}</span>
                            </button>
                          )}
                          {activeFile?.toLowerCase().endsWith('.tex') &&
                            activeFile !== selectedRootDoc && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedRootDoc(activeFile);
                                  setEditorMenuOpen(false);
                                }}
                                className="muho-paper-menu-item"
                              >
                                <PanelLeft className="h-3.5 w-3.5" />
                                <span>{t('设为编译主文档')}</span>
                              </button>
                            )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* External modification / 409 conflict protection banner */}
                {activeBuffer?.externalConflict && (
                  <div className="shrink-0 border-b border-amber-500/25 bg-amber-500/10 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2 text-[12px] text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span className="leading-snug">
                          {t('文件已被外部修改（可能由 Agent 更新），已保留你的未保存草稿')}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {typeof activeBuffer.externalConflict.diskContent === 'string' && (
                          <button
                            type="button"
                            onClick={() => setShowConflictDiff((v) => !v)}
                            className="h-6 rounded-md border border-amber-500/30 bg-canvas px-2 text-[11.5px] font-medium text-primary hover:bg-elevated"
                          >
                            {showConflictDiff ? t('收起对比') : t('对比外部改动')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (activeFile) {
                              void openFile(activeFile, { forceReloadFromDisk: true });
                            }
                          }}
                          className="h-6 rounded-md border border-amber-500/30 bg-canvas px-2 text-[11.5px] font-medium text-primary hover:bg-elevated"
                        >
                          {t('重新加载磁盘版')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveActive(true)}
                          className="h-6 rounded-md bg-amber-600 px-2 text-[11.5px] font-medium text-white hover:bg-amber-700"
                        >
                          {t('覆盖保存')}
                        </button>
                      </div>
                    </div>

                    {showConflictDiff &&
                      typeof activeBuffer.externalConflict.diskContent === 'string' && (
                        <div className="mt-2 grid max-h-40 grid-cols-1 gap-2 overflow-hidden sm:grid-cols-2">
                          <div className="flex min-h-0 flex-col rounded-md border border-hairline bg-canvas">
                            <div className="border-b border-hairline px-2 py-1 text-[10.5px] font-medium text-secondary">
                              {t('你的草稿')}
                            </div>
                            <pre className="max-h-32 overflow-auto p-2 font-mono-code text-[11px] leading-relaxed text-primary">
                              {activeBuffer.content}
                            </pre>
                          </div>
                          <div className="flex min-h-0 flex-col rounded-md border border-hairline bg-canvas">
                            <div className="border-b border-hairline px-2 py-1 text-[10.5px] font-medium text-secondary">
                              {t('磁盘最新')}
                            </div>
                            <pre className="max-h-32 overflow-auto p-2 font-mono-code text-[11px] leading-relaxed text-primary">
                              {activeBuffer.externalConflict.diskContent}
                            </pre>
                          </div>
                        </div>
                      )}
                  </div>
                )}

                {/* Non-conflict save error banner */}
                {saveErrorMsg && (
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-500/20 bg-rose-500/10 px-3 py-1.5 text-[12px] text-rose-600 dark:text-rose-400">
                    <span className="truncate">{t('保存失败：{0}', saveErrorMsg)}</span>
                    <button
                      type="button"
                      onClick={() => setSaveErrorMsg(null)}
                      aria-label={t('关闭提示')}
                      className="muho-paper-icon-btn h-5 w-5"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {/* Editor main content */}
                <div className="relative min-h-0 flex-1 overflow-hidden">
                  {activeBuffer ? (
                    <CodeEditor
                      docKey={`${missionId}:${nodeId}:${activeBuffer.path}`}
                      value={activeBuffer.content}
                      filename={activeBuffer.path}
                      language={activeBuffer.language}
                      editable={true}
                      softWrap={softWrap}
                      highlightLine={highlightTarget?.line ?? null}
                      highlightNonce={highlightTarget?.nonce ?? 0}
                      openSearchNonce={openSearchNonce}
                      errorLines={activeErrorLines}
                      onModClickLine={(line) => void handleForwardSync(line)}
                      onChange={handleEditorChange}
                      onSave={() => handleSaveActive()}
                      onCursorChange={setCursor}
                      onComposingChange={setIsComposing}
                    />
                  ) : fileLoadingPath === activeFile && activeFile ? (
                    <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-muted">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t('正在读取文件…')}</span>
                    </div>
                  ) : nonTextFile && nonTextFile.path === activeFile ? (
                    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                      {nonTextFile.status === 'image' && nonTextFile.imageUrl ? (
                        <img
                          src={nonTextFile.imageUrl}
                          alt={basenameRelPath(nonTextFile.path)}
                          className="max-h-[70%] max-w-full rounded-lg border border-hairline object-contain shadow-sm"
                        />
                      ) : (
                        <p className="max-w-xs text-[12.5px] text-secondary">
                          {nonTextFile.status === 'too_large'
                            ? t('文件超过在线编辑大小限制')
                            : t('该文件为二进制文件，无法在源码编辑器中直接编辑')}
                        </p>
                      )}
                      {selectedRootDoc && selectedRootDoc !== activeFile && (
                        <button
                          type="button"
                          onClick={() => void openFile(selectedRootDoc)}
                          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary hover:bg-elevated"
                        >
                          <FileCode2 className="h-3.5 w-3.5" />
                          <span>{t('切回主文档')}</span>
                        </button>
                      )}
                    </div>
                  ) : fileLoadFailure && fileLoadFailure.path === activeFile ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                      <p className="text-[12.5px] font-medium text-primary">
                        {t('读取文件失败')}
                      </p>
                      <p className="max-w-xs break-words text-[12px] text-secondary">
                        {fileLoadFailure.message}
                      </p>
                      {activeFile && (
                        <button
                          type="button"
                          onClick={() => void openFile(activeFile, { forceReloadFromDisk: true })}
                          className="mt-1 inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary hover:bg-elevated"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>{t('重试')}</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex h-full items-center justify-center p-6 text-center text-[12.5px] text-muted">
                      {t('选择左侧 .tex 或文本文件开始编辑')}
                    </div>
                  )}
                </div>

                {/* Collapsible Diagnostics Drawer */}
                <DiagnosticsPanel
                  diagnostics={latestDiagnostics}
                  log={latestLog}
                  compileError={compileError}
                  open={diagnosticsOpen}
                  onToggleOpen={() => setDiagnosticsOpen((v) => !v)}
                  onClose={() => {
                    setDiagnosticsOpen(false);
                    setCompileError(null);
                  }}
                  onJumpToDiagnostic={handleJumpToDiagnostic}
                />

                {/* Subtle status footer */}
                <div className="flex h-6 shrink-0 items-center justify-between gap-2 border-t border-hairline bg-rail/50 px-3 text-[11px] text-muted">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono-code">
                      {selectedRootDoc ?? activeFile ?? ''}
                    </span>
                    {dirtyFilesSet.size > 1 && (
                      <span className="shrink-0 text-amber-600 dark:text-amber-400">
                        {t('未保存草稿数量：{0}', dirtyFilesSet.size)}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono-code tabular-nums">
                    {t('行 {0}，列 {1}', cursor.line, cursor.col)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Drag Resizer */}
          {isSplitMode && (
            <div
              role="separator"
              aria-orientation={isNarrow ? 'horizontal' : 'vertical'}
              aria-valuenow={Math.round(splitRatio * 100)}
              title={t('拖动调整分栏比例（双击重置）')}
              onPointerDown={handleSplitterPointerDown}
              onDoubleClick={() => setSplitRatio(0.5)}
              className={`muho-paper-splitter ${
                isNarrow ? 'muho-paper-splitter-h' : 'muho-paper-splitter-v'
              } ${draggingSplit ? 'is-dragging' : ''}`}
            />
          )}

          {/* Secondary Pane: On-demand PDF Preview */}
          <div
            className={
              showPdf ? 'flex min-h-0 min-w-0 flex-col overflow-hidden' : 'hidden'
            }
            style={rightPaneStyle}
          >
            {hasActivatedPdf && (
              <PdfPreviewPane
                active={visible && showPdf}
                pdfBytes={displayedPdf?.bytes ?? null}
                pdfBuild={displayedPdf?.build ?? null}
                pendingPdf={pendingPdfAsset}
                failedPdfRevision={pdfErrorState?.revision ?? null}
                pdfLoading={pdfLoading || compileRestoring}
                pdfError={pdfErrorState?.message ?? null}
                compiling={compiling}
                compileFailed={compileFailed}
                isOutdated={pdfOutdated}
                localCompilerMissing={localCompilerMissing}
                compileSource={compileSource}
                zoom={pdfZoom}
                fitMode={pdfFitMode}
                currentPage={pdfPage}
                scrollTop={pdfScrollTop}
                highlight={pdfHighlight}
                downloadFilename={downloadFilename}
                onZoomChange={(nextZoom, nextFit) => {
                  setPdfZoom(nextZoom);
                  setPdfFitMode(nextFit);
                }}
                onPageChange={setPdfPage}
                onScrollTopChange={setPdfScrollTop}
                onTriggerCompile={(src) => void handleCompile(src)}
                onRetryLoadPdf={() => {
                  if (latestCompileBuild?.revision) {
                    setPdfErrorState(null);
                    void loadPdfForBuild(latestCompileBuild);
                  }
                }}
                onReverseSync={(pt) => void handleReverseSync(pt)}
                onPdfDecoded={handlePdfDecoded}
                onPdfDecodeError={handlePdfDecodeError}
              />
            )}

            {/* Show diagnostics in PDF-only / terminal-pdf mode too */}
            {!showSource && (
              <DiagnosticsPanel
                diagnostics={latestDiagnostics}
                log={latestLog}
                compileError={compileError}
                open={diagnosticsOpen}
                onToggleOpen={() => setDiagnosticsOpen((v) => !v)}
                onClose={() => {
                  setDiagnosticsOpen(false);
                  setCompileError(null);
                }}
                onJumpToDiagnostic={handleJumpToDiagnostic}
              />
            )}
          </div>
        </div>

        {/* Transient SyncTeX feedback pill */}
        {syncToast && (
          <div
            role="status"
            className="pointer-events-none absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded-full border border-hairline bg-surface/95 px-3 py-1 text-[12px] text-primary shadow-md backdrop-blur-sm"
          >
            {syncToast}
          </div>
        )}
      </div>
    </div>
  );
};

export default PaperWorkspace;
