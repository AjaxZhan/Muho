import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  FileText,
  Loader2,
  Maximize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { usePaperLocale } from './i18n';
import {
  basenameRelPath,
  clampPdfZoom,
  cssToPdfPoint,
  formatShortRevision,
  pdfPointToCss,
} from './latexUtils';
import { loadPdfJs } from './pdfLoader';
import type {
  PaperCompileResult,
  PaperCompileSource,
  PaperPdfAsset,
  PaperPdfHighlight,
  PdfFitMode,
} from './types';

export interface PdfPreviewPaneProps {
  /** Whether the PDF pane is currently visible on screen (skips rendering when hidden). */
  active: boolean;
  /** Raw compiled PDF bytes for the currently displayed successful build. */
  pdfBytes: ArrayBuffer | null;
  /** Metadata of the build that produced `pdfBytes`. */
  pdfBuild: PaperCompileResult | null;
  /** Optional newly downloaded PDF awaiting PDF.js decode before atomic commit. */
  pendingPdf?: PaperPdfAsset | null;
  /** Revision whose PDF download or decode failed while retaining a previous PDF. */
  failedPdfRevision?: string | null;
  /** Whether PDF binary is currently being fetched. */
  pdfLoading: boolean;
  /** Fetch or decode error message if PDF failed to load. */
  pdfError: string | null;
  /** Whether a compilation is currently in flight. */
  compiling: boolean;
  /** Whether the latest compilation attempt failed (while showing previous successful PDF). */
  compileFailed: boolean;
  /** True when the user/Agent edited files since `pdfBuild` was compiled. */
  isOutdated: boolean;
  /** True when local compiler is unavailable so we suggest Cloud Synced preview. */
  localCompilerMissing: boolean;
  /** Currently selected compile source. */
  compileSource: PaperCompileSource;
  /** Current zoom ratio (0.5 - 3.0). */
  zoom: number;
  fitMode: PdfFitMode;
  currentPage: number;
  scrollTop: number;
  highlight: PaperPdfHighlight | null;
  downloadFilename: string;
  onZoomChange: (zoom: number, fitMode: PdfFitMode) => void;
  onPageChange: (page: number) => void;
  onScrollTopChange: (scrollTop: number) => void;
  onTriggerCompile: (source?: PaperCompileSource) => void;
  onRetryLoadPdf: () => void;
  onReverseSync: (point: { page: number; x: number; y: number; revision?: string }) => void;
  /** Invoked once PDF.js finishes decoding `pendingPdf` / `pdfBytes` and switches atomically. */
  onPdfDecoded?: (asset: PaperPdfAsset) => void;
  /** Invoked when PDF.js fails to decode `pendingPdf` / `pdfBytes` while retaining previous view. */
  onPdfDecodeError?: (revision: string, message: string) => void;
}

interface PageMetrics {
  widthPt: number;
  heightPt: number;
}

interface CommittedPdfView {
  doc: PDFDocumentProxy;
  metrics: PageMetrics[];
  bytes: ArrayBuffer;
  build: PaperCompileResult | null;
  commitId: number;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  metrics: PageMetrics;
  highlight: PaperPdfHighlight | null;
  onReverseSync: (point: { page: number; x: number; y: number }) => void;
  hintTitle: string;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = React.memo(
  ({ pdfDoc, pageNumber, scale, metrics, highlight, onReverseSync, hintTitle }) => {
    const wrapperRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [inView, setInView] = useState(pageNumber <= 3);
    const [clickRipple, setClickRipple] = useState<{ left: number; top: number; id: number } | null>(
      null,
    );

    const cssWidth = Math.max(1, Math.round(metrics.widthPt * scale));
    const cssHeight = Math.max(1, Math.round(metrics.heightPt * scale));

    // Lazy-render pages near the viewport to keep large papers snappy
    useEffect(() => {
      const el = wrapperRef.current;
      if (!el || typeof IntersectionObserver === 'undefined') {
        setInView(true);
        return;
      }
      const obs = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry?.isIntersecting) {
            setInView(true);
          }
        },
        { rootMargin: '600px 0px' },
      );
      obs.observe(el);
      return () => obs.disconnect();
    }, []);

    useEffect(() => {
      if (!inView) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      let cancelled = false;
      let renderTask: RenderTask | null = null;
      let loadedPage: PDFPageProxy | null = null;

      void (async () => {
        try {
          loadedPage = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
          const viewport = loadedPage.getViewport({ scale });
          const pixelW = Math.max(1, Math.floor(viewport.width * dpr));
          const pixelH = Math.max(1, Math.floor(viewport.height * dpr));

          if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
          }
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;

          renderTask = loadedPage.render({
            canvas,
            viewport,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          await renderTask.promise;
        } catch (err) {
          // Ignore cancellations caused by zoom/resize/unmount
          const name = err instanceof Error ? err.name : '';
          if (!cancelled && name !== 'RenderingCancelledException') {
            // Render error silently ignored per-page; container keeps frame
          }
        }
      })();

      return () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {
          // Ignore cancel error
        }
      };
    }, [pdfDoc, pageNumber, scale, inView]);

    const triggerInverseFromEvent = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const offsetX = e.clientX - rect.left;
        const offsetY = e.clientY - rect.top;
        const pt = cssToPdfPoint(offsetX, offsetY, scale, metrics.widthPt, metrics.heightPt);
        setClickRipple({ left: offsetX, top: offsetY, id: Date.now() });
        onReverseSync({ page: pageNumber, x: pt.x, y: pt.y });
      },
      [metrics.heightPt, metrics.widthPt, onReverseSync, pageNumber, scale],
    );

    useEffect(() => {
      if (!clickRipple) return;
      const timer = window.setTimeout(() => setClickRipple(null), 650);
      return () => window.clearTimeout(timer);
    }, [clickRipple]);

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          triggerInverseFromEvent(e);
        }
      },
      [triggerInverseFromEvent],
    );

    const handleDoubleClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        triggerInverseFromEvent(e);
      },
      [triggerInverseFromEvent],
    );

    const activeHighlight =
      highlight && highlight.page === pageNumber
        ? pdfPointToCss(highlight.x, highlight.y, scale)
        : null;

    return (
      <div
        ref={wrapperRef}
        data-pdf-page={pageNumber}
        title={hintTitle}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        className="muho-paper-pdf-page"
        style={{ width: `${cssWidth}px`, height: `${cssHeight}px` }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        {activeHighlight && (
          <div
            key={highlight?.nonce}
            className="muho-paper-synctex-pulse"
            style={{
              left: `${Math.max(8, activeHighlight.left - 18)}px`,
              top: `${Math.max(6, activeHighlight.top - 10)}px`,
              width: `${Math.min(cssWidth - 16, Math.max(120, cssWidth * 0.45))}px`,
              height: '22px',
            }}
          />
        )}
        {clickRipple && (
          <span
            key={clickRipple.id}
            className="muho-paper-synctex-click"
            style={{ left: `${clickRipple.left}px`, top: `${clickRipple.top}px` }}
          />
        )}
      </div>
    );
  },
);

PdfPageCanvas.displayName = 'PdfPageCanvas';

export const PdfPreviewPane: React.FC<PdfPreviewPaneProps> = ({
  active,
  pdfBytes,
  pdfBuild,
  pendingPdf = null,
  failedPdfRevision = null,
  pdfLoading,
  pdfError,
  compiling,
  compileFailed,
  isOutdated,
  localCompilerMissing,
  compileSource,
  zoom,
  fitMode,
  currentPage,
  scrollTop,
  highlight,
  downloadFilename,
  onZoomChange,
  onPageChange,
  onScrollTopChange,
  onTriggerCompile,
  onRetryLoadPdf,
  onReverseSync,
  onPdfDecoded,
  onPdfDecodeError,
}) => {
  const { locale, t } = usePaperLocale();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [committedView, setCommittedView] = useState<CommittedPdfView | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [activeHighlight, setActiveHighlight] = useState<PaperPdfHighlight | null>(null);
  const restoredScrollRef = useRef<boolean>(false);
  const attemptedBytesRef = useRef<ArrayBuffer | null>(null);
  const committedBytesRef = useRef<ArrayBuffer | null>(null);
  const commitSeqRef = useRef<number>(0);
  const zoomMenuRef = useRef<HTMLDivElement>(null);
  const onPdfDecodedRef = useRef(onPdfDecoded);
  const onPdfDecodeErrorRef = useRef(onPdfDecodeError);
  onPdfDecodedRef.current = onPdfDecoded;
  onPdfDecodeErrorRef.current = onPdfDecodeError;
  committedBytesRef.current = committedView?.bytes ?? null;

  const pdfDoc = committedView?.doc ?? null;
  const pageMetrics = committedView?.metrics ?? [];
  const candidateBytes = pendingPdf?.bytes ?? pdfBytes;
  const candidateBuild = pendingPdf ? pendingPdf.build : pdfBuild;

  // Observe container dimensions for fit-width / fit-page calculation
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      setViewportSize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Close zoom popover on outside click / Escape
  useEffect(() => {
    if (!zoomMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        zoomMenuRef.current &&
        e.target instanceof globalThis.Node &&
        !zoomMenuRef.current.contains(e.target)
      ) {
        setZoomMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setZoomMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [zoomMenuOpen]);

  // Decode PDF bytes on demand only when pane is active and candidate bytes changed.
  // Only commits `doc`, `metrics`, `bytes`, and `build` atomically after decode succeeds.
  useEffect(() => {
    if (!active || !candidateBytes) return;
    if (
      committedBytesRef.current === candidateBytes ||
      attemptedBytesRef.current === candidateBytes
    ) {
      return;
    }
    let cancelled = false;
    let committed = false;
    let loadingTask: ReturnType<Awaited<ReturnType<typeof loadPdfJs>>['getDocument']> | null = null;
    setDecoding(true);
    setDecodeError(null);

    void (async () => {
      try {
        const pdfjs = await loadPdfJs();
        if (cancelled) return;
        // Clone bytes because PDF.js transfers the underlying ArrayBuffer to the worker
        const dataCopy = new Uint8Array(candidateBytes.slice(0));
        loadingTask = pdfjs.getDocument({ data: dataCopy });
        const loadedDoc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy().catch(() => undefined);
          return;
        }
        const metrics: PageMetrics[] = [];
        for (let p = 1; p <= loadedDoc.numPages; p += 1) {
          const page = await loadedDoc.getPage(p);
          if (cancelled) {
            void loadedDoc.loadingTask.destroy().catch(() => undefined);
            return;
          }
          const vp = page.getViewport({ scale: 1 });
          metrics.push({ widthPt: vp.width, heightPt: vp.height });
        }
        if (cancelled) {
          void loadedDoc.loadingTask.destroy().catch(() => undefined);
          return;
        }
        committed = true;
        attemptedBytesRef.current = candidateBytes;
        const commitId = ++commitSeqRef.current;
        setCommittedView((prev) => {
          if (prev && prev.doc !== loadedDoc) {
            void prev.doc.loadingTask.destroy().catch(() => undefined);
          }
          return {
            doc: loadedDoc,
            metrics,
            bytes: candidateBytes,
            build: candidateBuild,
            commitId,
          };
        });
        setDecodeError(null);
        setDecoding(false);
        if (candidateBuild) {
          onPdfDecodedRef.current?.({ build: candidateBuild, bytes: candidateBytes });
        }
      } catch (err) {
        if (cancelled) return;
        attemptedBytesRef.current = candidateBytes;
        const msg = err instanceof Error ? err.message : String(err);
        setDecoding(false);
        setDecodeError(msg);
        if (candidateBuild?.revision) {
          onPdfDecodeErrorRef.current?.(candidateBuild.revision, msg);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (!committed) {
        setDecoding(false);
        if (loadingTask) {
          void loadingTask.destroy().catch(() => undefined);
        }
      }
    };
  }, [active, candidateBytes, candidateBuild]);

  // Clear decoded PDF when both committed and pending bytes are explicitly cleared (e.g., generation switch)
  useEffect(() => {
    if (pdfBytes !== null || pendingPdf !== null) return;
    attemptedBytesRef.current = null;
    setDecodeError(null);
    setDecoding(false);
    setCommittedView((prev) => {
      if (prev) void prev.doc.loadingTask.destroy().catch(() => undefined);
      return null;
    });
  }, [pdfBytes, pendingPdf]);

  // Destroy PDF document cleanly on unmount
  useEffect(() => {
    return () => {
      setCommittedView((prev) => {
        if (prev) void prev.doc.loadingTask.destroy().catch(() => undefined);
        return null;
      });
    };
  }, []);

  const firstPage = pageMetrics[0];
  const effectiveScale = useMemo(() => {
    if (!firstPage || firstPage.widthPt <= 0 || firstPage.heightPt <= 0) {
      return clampPdfZoom(zoom);
    }
    const padX = 40;
    const padY = 40;
    if (fitMode === 'width' && viewportSize.width > padX + 80) {
      return clampPdfZoom((viewportSize.width - padX) / firstPage.widthPt);
    }
    if (
      fitMode === 'page' &&
      viewportSize.width > padX + 80 &&
      viewportSize.height > padY + 80
    ) {
      const byW = (viewportSize.width - padX) / firstPage.widthPt;
      const byH = (viewportSize.height - padY) / firstPage.heightPt;
      return clampPdfZoom(Math.min(byW, byH));
    }
    return clampPdfZoom(zoom);
  }, [firstPage, fitMode, viewportSize.height, viewportSize.width, zoom]);

  // Restore scroll position once PDF pages are mounted or when returning from hidden state
  useEffect(() => {
    if (!active || !pdfDoc || pageMetrics.length === 0) {
      restoredScrollRef.current = false;
      return;
    }
    const el = scrollRef.current;
    if (!el || restoredScrollRef.current) return;
    restoredScrollRef.current = true;
    if (scrollTop > 0) {
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollTop;
        }
      });
    }
  }, [active, pdfDoc, pageMetrics.length, scrollTop]);

  // Forward SyncTeX highlight & scroll into view
  useEffect(() => {
    if (!highlight || !active || !pdfDoc) return;
    setActiveHighlight(highlight);
    const el = scrollRef.current;
    if (el) {
      const targetPageEl = el.querySelector<HTMLElement>(
        `[data-pdf-page="${highlight.page}"]`,
      );
      if (targetPageEl) {
        const ptCss = pdfPointToCss(highlight.x, highlight.y, effectiveScale);
        const desiredTop = Math.max(
          0,
          targetPageEl.offsetTop + ptCss.top - el.clientHeight * 0.35,
        );
        el.scrollTo({ top: desiredTop, behavior: 'smooth' });
        onPageChange(highlight.page);
      }
    }
    const timer = window.setTimeout(() => {
      setActiveHighlight((cur) => (cur?.nonce === highlight.nonce ? null : cur));
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [highlight, active, pdfDoc, effectiveScale, onPageChange]);

  // Track current visible page & scroll position while scrolling
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    onScrollTopChange(el.scrollTop);
    const pageEls = el.querySelectorAll<HTMLElement>('[data-pdf-page]');
    if (pageEls.length === 0) return;
    const mid = el.scrollTop + el.clientHeight * 0.32;
    let bestPage = 1;
    for (const node of pageEls) {
      const top = node.offsetTop;
      const bottom = top + node.offsetHeight;
      const num = Number.parseInt(node.dataset.pdfPage ?? '1', 10) || 1;
      if (mid >= top && mid <= bottom) {
        bestPage = num;
        break;
      }
      if (top <= mid) {
        bestPage = num;
      }
    }
    if (bestPage !== currentPage) {
      onPageChange(bestPage);
    }
  }, [currentPage, onPageChange, onScrollTopChange]);

  // Ctrl/Cmd + Wheel zoom inside PDF viewport
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      onZoomChange(clampPdfZoom(effectiveScale + delta), 'custom');
    },
    [effectiveScale, onZoomChange],
  );

  const scrollToPage = useCallback(
    (targetPage: number) => {
      const total = pageMetrics.length;
      if (total === 0) return;
      const clamped = Math.min(total, Math.max(1, targetPage));
      onPageChange(clamped);
      const el = scrollRef.current;
      const node = el?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`);
      if (el && node) {
        el.scrollTo({ top: Math.max(0, node.offsetTop - 16), behavior: 'smooth' });
      }
    },
    [onPageChange, pageMetrics.length],
  );

  const effectiveBuild = committedView?.build ?? pdfBuild;
  const effectiveDownloadBytes = committedView?.bytes ?? null;
  const effectiveDownloadFilename = useMemo(() => {
    if (effectiveBuild?.rootDoc) {
      const base = basenameRelPath(effectiveBuild.rootDoc);
      return `${base.replace(/\.tex$/i, '')}.pdf`;
    }
    return downloadFilename.endsWith('.pdf') ? downloadFilename : `${downloadFilename}.pdf`;
  }, [downloadFilename, effectiveBuild?.rootDoc]);

  const handleDownload = useCallback(() => {
    if (!effectiveDownloadBytes) return;
    const blob = new Blob([effectiveDownloadBytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = effectiveDownloadFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, [effectiveDownloadBytes, effectiveDownloadFilename]);

  const handlePageReverseSync = useCallback(
    (point: { page: number; x: number; y: number }) => {
      onReverseSync({
        ...point,
        revision: committedView?.build?.revision,
      });
    },
    [committedView?.build?.revision, onReverseSync],
  );

  const totalPages = pageMetrics.length;
  const zoomPercent = Math.round(effectiveScale * 100);
  const sourceLabel = effectiveBuild
    ? effectiveBuild.source === 'cloud'
      ? t('PDF · 云端已同步')
      : t('PDF · 本地编译')
    : t('PDF · 上次编译');
  const displayedRevShort = effectiveBuild?.revision
    ? formatShortRevision(effectiveBuild.revision)
    : '';
  const failedRevShort = failedPdfRevision ? formatShortRevision(failedPdfRevision) : '';

  const displayError = pdfError ?? decodeError;
  const hasPdf = Boolean(pdfDoc && totalPages > 0);
  const hasRetainedPreview = hasPdf || Boolean(pdfBytes && effectiveBuild);
  const retainedOldAfterError = Boolean(displayError && hasRetainedPreview);

  return (
    <div
      className="muho-paper-pane flex h-full min-h-0 min-w-0 flex-col bg-surface"
      data-pdf-revision={effectiveBuild?.revision ?? undefined}
      data-pdf-source={effectiveBuild?.source ?? undefined}
    >
      {/* Sub-header matching desk.png restraint */}
      <div className="muho-paper-subbar flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-hairline bg-canvas/90 px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span className="truncate text-[12px] font-medium text-secondary">
            {sourceLabel}
          </span>
          {displayedRevShort && (
            <span
              data-testid="muho-paper-pdf-revision"
              title={effectiveBuild?.revision}
              className="hidden shrink-0 rounded border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-secondary sm:inline-flex"
            >
              {displayedRevShort}
            </span>
          )}
          {effectiveBuild?.source === 'cloud' && (
            <span
              className="hidden items-center gap-1 rounded-full border border-hairline bg-elevated px-1.5 py-0.5 text-[10.5px] text-secondary sm:inline-flex"
              title={t('云端预览仅反映最近一次已同步到 Overleaf 的稿件')}
            >
              <Cloud className="h-2.5 w-2.5" />
              {t('云端')}
            </span>
          )}
          {hasPdf && compileFailed && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-400"
              title={t('编译失败，保留上次成功预览')}
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              {t('上次成功')}
            </span>
          )}
          {hasPdf && !compileFailed && displayError && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-600 dark:text-rose-400"
              title={displayError}
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              {t('PDF 加载失败')}
            </span>
          )}
          {hasPdf && !compileFailed && !displayError && isOutdated && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-400">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              {t('稿件已修改')}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {totalPages > 1 && (
            <div className="mr-1.5 flex items-center gap-0.5 text-[11.5px] text-secondary tabular-nums">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => scrollToPage(currentPage - 1)}
                title={t('上一页')}
                aria-label={t('上一页')}
                className="muho-paper-icon-btn h-6 w-6 disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-1 text-[11.5px]">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => scrollToPage(currentPage + 1)}
                title={t('下一页')}
                aria-label={t('下一页')}
                className="muho-paper-icon-btn h-6 w-6 disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={!hasPdf}
            onClick={() => onZoomChange(clampPdfZoom(effectiveScale - 0.15), 'custom')}
            title={t('缩小')}
            aria-label={t('缩小')}
            className="muho-paper-icon-btn h-6 w-6 disabled:opacity-35"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <div ref={zoomMenuRef} className="relative">
            <button
              type="button"
              disabled={!hasPdf}
              onClick={() => setZoomMenuOpen((v) => !v)}
              className="h-6 min-w-[46px] rounded-md px-1.5 text-center text-[11.5px] font-medium tabular-nums text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:opacity-35"
            >
              {zoomPercent}%
            </button>
            {zoomMenuOpen && (
              <div className="muho-paper-popover right-0 top-full mt-1 w-36 py-1">
                <button
                  type="button"
                  onClick={() => {
                    onZoomChange(effectiveScale, 'width');
                    setZoomMenuOpen(false);
                  }}
                  className={`muho-paper-menu-item ${fitMode === 'width' ? 'is-active' : ''}`}
                >
                  <Maximize2 className="h-3 w-3" />
                  <span>{t('适合宽度')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onZoomChange(effectiveScale, 'page');
                    setZoomMenuOpen(false);
                  }}
                  className={`muho-paper-menu-item ${fitMode === 'page' ? 'is-active' : ''}`}
                >
                  <FileText className="h-3 w-3" />
                  <span>{t('适合整页')}</span>
                </button>
                <div className="my-1 h-px bg-hairline" />
                {[0.75, 1, 1.25, 1.5, 2].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      onZoomChange(preset, 'custom');
                      setZoomMenuOpen(false);
                    }}
                    className={`muho-paper-menu-item tabular-nums ${
                      fitMode === 'custom' && Math.abs(zoom - preset) < 0.02 ? 'is-active' : ''
                    }`}
                  >
                    <span>{Math.round(preset * 100)}%</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={!hasPdf}
            onClick={() => onZoomChange(clampPdfZoom(effectiveScale + 0.15), 'custom')}
            title={t('放大')}
            aria-label={t('放大')}
            className="muho-paper-icon-btn h-6 w-6 disabled:opacity-35"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!effectiveDownloadBytes}
            onClick={handleDownload}
            title={
              displayedRevShort
                ? `${t('下载 PDF')} (${displayedRevShort})`
                : t('下载 PDF')
            }
            aria-label={t('下载 PDF')}
            className="muho-paper-icon-btn ml-0.5 h-6 w-6 disabled:opacity-35"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Subtle hairline progress bar while compiling or fetching/decoding PDF */}
      {(compiling || pdfLoading || decoding) && (
        <div className="muho-paper-progress-bar" aria-hidden="true" />
      )}

      {/* Non-blocking failure banner when retaining previous PDF revision */}
      {retainedOldAfterError && displayError && (
        <div
          role="alert"
          data-testid="muho-paper-pdf-error-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rose-500/25 bg-rose-500/10 px-3 py-1.5 text-[12px] text-rose-700 dark:text-rose-300"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">
              {t('PDF 加载失败')}
              {failedRevShort ? ` (${failedRevShort})` : ''}
              {`: ${displayError}`}
              {displayedRevShort
                ? locale === 'en'
                  ? ` · Showing ${displayedRevShort}`
                  : ` · 保留旧版 ${displayedRevShort}`
                : ''}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={pdfLoading || decoding}
              onClick={onRetryLoadPdf}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-rose-500/30 bg-canvas px-2 text-[11px] font-medium text-primary hover:bg-elevated disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t('重试')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main scrollable PDF viewport */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        className="muho-paper-pdf-stage relative flex-1 overflow-auto"
      >
        {hasPdf && pdfDoc ? (
          <div className="mx-auto flex w-fit flex-col items-center gap-4 px-5 py-5">
            {pageMetrics.map((metrics, index) => (
              <PdfPageCanvas
                key={`${committedView?.commitId ?? 0}-${index + 1}`}
                pdfDoc={pdfDoc}
                pageNumber={index + 1}
                scale={effectiveScale}
                metrics={metrics}
                highlight={activeHighlight}
                onReverseSync={handlePageReverseSync}
                hintTitle={t('双击页面跳转源码')}
              />
            ))}
          </div>
        ) : pdfLoading || decoding ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2.5 p-6 text-secondary">
            <Loader2 className="h-5 w-5 animate-spin text-muted" />
            <span className="text-[12.5px]">{t('正在加载 PDF…')}</span>
          </div>
        ) : localCompilerMissing && compileSource === 'local' ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center p-6 text-center">
            <div className="max-w-xs space-y-3">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-hairline bg-canvas text-secondary">
                <Cloud className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <p className="text-[13px] font-medium text-primary">
                  {t('本机缺少本地 LaTeX 编译引擎')}
                </p>
                <p className="text-[12px] leading-relaxed text-secondary">
                  {t('可安装本地编译器（如 Tectonic），或直接预览最近一次已同步到 Overleaf 的 PDF。')}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={compiling}
                  onClick={() => onTriggerCompile('cloud')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  <span>{t('改用云端已同步预览')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : displayError && !hasRetainedPreview ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center p-6 text-center">
            <div className="max-w-xs space-y-3">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-rose-500/25 bg-rose-500/10 text-rose-500">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <p className="text-[13px] font-medium text-primary">{t('PDF 加载失败')}</p>
                <p className="break-words text-[12px] text-secondary">{displayError}</p>
              </div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onRetryLoadPdf}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-canvas px-2.5 text-[12px] text-primary hover:bg-elevated"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{t('重试')}</span>
                </button>
                <button
                  type="button"
                  disabled={compiling}
                  onClick={() => onTriggerCompile()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium"
                >
                  <Play className="h-3 w-3" />
                  <span>{t('重新编译')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center p-6 text-center">
            <div className="max-w-xs space-y-3">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-hairline bg-canvas text-muted">
                <FileText className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <p className="text-[13px] font-medium text-primary">{t('尚未编译论文')}</p>
                <p className="text-[12px] leading-relaxed text-secondary">
                  {t('点击上方“编译”生成预览，支持本地快速编译与云端已同步预览。')}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={compiling}
                  onClick={() => onTriggerCompile(compileSource)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {compiling ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>{compiling ? t('编译中…') : t('立即编译')}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
