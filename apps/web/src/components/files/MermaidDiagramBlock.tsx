import { tr } from '../../i18n';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Eye,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ThemeId } from '../../types/muho';
import {
  extractSvgViewBoxWidth,
  normalizeThemeId,
  renderMermaidDiagram,
} from './mermaidRenderer';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.25;

function readDocumentTheme(): ThemeId {
  if (typeof document === 'undefined') return 'porcelain';
  return normalizeThemeId(document.documentElement.getAttribute('data-theme'));
}

export function useDocumentTheme(): ThemeId {
  const [theme, setTheme] = useState<ThemeId>(() => readDocumentTheme());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const root = document.documentElement;
    const sync = () => {
      const next = readDocumentTheme();
      setTheme((prev) => (prev === next ? prev : next));
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}

function formatMermaidError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    const firstLine = err.message.trim().split('\n')[0] ?? err.message.trim();
    return firstLine.length > 220 ? `${firstLine.slice(0, 220)}…` : firstLine;
  }
  return tr('语法解析失败，请切换源码查看详情');
}

export interface MermaidDiagramBlockProps {
  code: string;
  compact?: boolean;
}

export const MermaidDiagramBlock: React.FC<MermaidDiagramBlockProps> = ({
  code,
  compact = false,
}) => {
  const activeTheme = useDocumentTheme();
  const [viewMode, setViewMode] = useState<'diagram' | 'source'>('diagram');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [copied, setCopied] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [modalZoom, setModalZoom] = useState(1);

  const naturalWidth = useMemo(() => (svg ? extractSvgViewBoxWidth(svg) : null), [svg]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    renderMermaidDiagram(code, activeTheme)
      .then((renderedSvg) => {
        if (cancelled) return;
        setSvg(renderedSvg);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setSvg(null);
        setError(formatMermaidError(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [code, activeTheme]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const clampZoom = (next: number) =>
    Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100));

  const diagramZoomStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (zoom === 1) return undefined;
    if (naturalWidth) {
      return { width: `${Math.max(120, Math.round(naturalWidth * zoom))}px` };
    }
    return { width: `${Math.round(zoom * 100)}%` };
  }, [zoom, naturalWidth]);

  const modalZoomStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (modalZoom === 1) return undefined;
    if (naturalWidth) {
      return { width: `${Math.max(160, Math.round(naturalWidth * modalZoom))}px` };
    }
    return { width: `${Math.round(modalZoom * 100)}%` };
  }, [modalZoom, naturalWidth]);

  const showDiagramControls = viewMode === 'diagram' && Boolean(svg) && !error;

  return (
    <>
      <div
        className={`muho-hljs muho-mermaid-card ${compact ? 'my-2' : 'my-3'} overflow-hidden rounded-xl border border-hairline bg-surface`}
        data-mermaid-block="true"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-elevated/60 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="font-mono-code text-[11px] text-muted">mermaid</span>
            {error && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/12 px-1.5 py-0.5 text-[10.5px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>{tr('渲染降级')}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {showDiagramControls && (
              <div className="mr-1 inline-flex items-center rounded-md border border-hairline bg-surface/70 p-0.5">
                <button
                  type="button"
                  onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
                  disabled={zoom <= MIN_ZOOM}
                  title={tr('缩小')}
                  aria-label={tr('缩小 Mermaid 图表')}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-secondary hover:bg-elevated hover:text-primary disabled:opacity-35 cursor-pointer disabled:cursor-default"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  title={tr('重置缩放')}
                  className="px-1.5 font-mono-code text-[10.5px] text-secondary hover:text-primary cursor-pointer"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
                  disabled={zoom >= MAX_ZOOM}
                  title={tr('放大')}
                  aria-label={tr('放大 Mermaid 图表')}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-secondary hover:bg-elevated hover:text-primary disabled:opacity-35 cursor-pointer disabled:cursor-default"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
              </div>
            )}

            {showDiagramControls && (
              <button
                type="button"
                onClick={() => {
                  setModalZoom(1);
                  setFullscreen(true);
                }}
                title={tr('全屏查看')}
                aria-label={tr('全屏查看 Mermaid 图表')}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            )}

            <div className="inline-flex items-center rounded-md border border-hairline bg-surface/70 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('diagram')}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                  viewMode === 'diagram'
                    ? 'bg-elevated font-medium text-primary'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                <Eye className="h-3 w-3" />
                <span>{tr('图表')}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('source')}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                  viewMode === 'source'
                    ? 'bg-elevated font-medium text-primary'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                <Code2 className="h-3 w-3" />
                <span>{tr('源码')}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-500" />
                  <span>{tr('已复制')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>{tr('复制')}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {viewMode === 'source' ? (
          <pre className="m-0 overflow-x-auto p-3.5 font-mono-code text-[12.5px] leading-[1.6] text-primary">
            <code>{code}</code>
          </pre>
        ) : error ? (
          <div>
            <div className="flex items-start gap-2 border-b border-hairline bg-amber-500/8 px-3.5 py-2 text-[12px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0">
                <div className="font-medium">{tr('Mermaid 图表渲染失败，已回退展示源码')}</div>
                <div className="mt-0.5 break-words font-mono-code text-[11px] opacity-85">
                  {error}
                </div>
              </div>
            </div>
            <pre className="m-0 overflow-x-auto p-3.5 font-mono-code text-[12.5px] leading-[1.6] text-primary">
              <code>{code}</code>
            </pre>
          </div>
        ) : svg ? (
          <div
            className={`muho-mermaid-viewport overflow-x-auto ${compact ? 'p-3' : 'p-4'}`}
          >
            <div
              className={`muho-mermaid-svg mx-auto ${zoom !== 1 ? 'muho-mermaid-zoomed' : ''}`}
              style={diagramZoomStyle}
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        ) : (
          <div className="flex items-center justify-center px-4 py-6 text-[12px] text-muted">
            {loading ? tr('正在渲染 Mermaid 图表…') : tr('暂无可展示的 Mermaid 图表')}
          </div>
        )}
      </div>

      {fullscreen &&
        svg &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label={tr('Mermaid 图表全屏预览')}
            onClick={() => setFullscreen(false)}
          >
            <div
              className="flex max-h-[90vh] w-[min(94vw,1280px)] flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-hairline bg-elevated/70 px-4 py-2.5">
                <span className="font-mono-code text-[12px] text-secondary">
                  {tr('mermaid · 全屏预览')}
                </span>
                <div className="flex items-center gap-1.5">
                  <div className="inline-flex items-center rounded-md border border-hairline bg-surface p-0.5">
                    <button
                      type="button"
                      onClick={() => setModalZoom((z) => clampZoom(z - ZOOM_STEP))}
                      disabled={modalZoom <= MIN_ZOOM}
                      title={tr('缩小')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-secondary hover:bg-elevated hover:text-primary disabled:opacity-35 cursor-pointer disabled:cursor-default"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[44px] text-center font-mono-code text-[11px] text-secondary">
                      {Math.round(modalZoom * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setModalZoom((z) => clampZoom(z + ZOOM_STEP))}
                      disabled={modalZoom >= MAX_ZOOM}
                      title={tr('放大')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-secondary hover:bg-elevated hover:text-primary disabled:opacity-35 cursor-pointer disabled:cursor-default"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalZoom(1)}
                      title={tr('重置缩放')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-1 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                        <span>{tr('已复制')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>{tr('复制源码')}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setFullscreen(false)}
                    aria-label={tr('关闭全屏预览')}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="muho-mermaid-viewport flex-1 overflow-auto p-6">
                <div
                  className={`muho-mermaid-svg mx-auto ${modalZoom !== 1 ? 'muho-mermaid-zoomed' : ''}`}
                  style={modalZoomStyle}
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
