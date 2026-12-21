import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, ExternalLink, ImageOff } from 'lucide-react';
import { daemonApi } from '../../api/daemonClient';
import { MissionFileScope } from '../../types/muho';
import { invokeLocalOpenUrl, isTauriDesktop } from '../../utils/desktopBridge';
import {
  extractHrefAnchor,
  isSafeExternalHref,
  resolveRelativeExternalPath,
  resolveRelativeSandboxPath,
} from '../../utils/fileSandbox';
import { highlightCodeToSafeHtml } from './highlightEngine';
import {
  buildImageCandidatePaths,
  convertObsidianImageEmbeds,
  parseMarkdownImageWidthTitle,
} from './markdownImageUtils';
import { MermaidDiagramBlock } from './MermaidDiagramBlock';
import { isMermaidLanguage } from './mermaidRenderer';

interface MarkdownFileViewerProps {
  content: string;
  missionId: string;
  scope: MissionFileScope;
  currentRelPath: string;
  isExternal?: boolean;
  liveMode: boolean;
  anchor?: string | null;
  anchorNonce?: number;
  onNavigateRelativeFile: (relPath: string, anchor?: string) => void;
  onNavigateExternalFile?: (absPath: string, anchor?: string) => void;
}

const REMARK_PLUGINS = [remarkGfm];
const IMAGE_FETCH_TIMEOUT_MS = 25_000;
const MAX_IMAGE_BLOB_CACHE = 32;

// Cache winning resolved paths and raw Blobs across re-renders & source/preview toggles
// so large images over SSH tunnels are downloaded once instead of restarted on every parent tick.
const resolvedCandidateCache = new Map<string, string>();
const noteAttachmentDirCache = new Map<string, string>();
const imageBlobCache = new Map<string, Blob>();

function getCachedBlob(key: string): Blob | null {
  const hit = imageBlobCache.get(key);
  if (!hit) return null;
  imageBlobCache.delete(key);
  imageBlobCache.set(key, hit);
  return hit;
}

function setCachedBlob(key: string, blob: Blob): void {
  if (blob.size > 8 * 1024 * 1024) return;
  if (imageBlobCache.has(key)) imageBlobCache.delete(key);
  imageBlobCache.set(key, blob);
  while (imageBlobCache.size > MAX_IMAGE_BLOB_CACHE) {
    const oldest = imageBlobCache.keys().next().value;
    if (oldest) imageBlobCache.delete(oldest);
    else break;
  }
}

function dirOfPath(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(0, idx) : '';
}

function buildTimedSignal(outer: AbortSignal, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  if (outer.aborted) {
    inner.abort();
  } else {
    outer.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = window.setTimeout(() => inner.abort(), timeoutMs);
  return {
    signal: inner.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      outer.removeEventListener('abort', onOuterAbort);
    },
  };
}

const SandboxedMarkdownImage: React.FC<{
  src: string;
  alt?: string;
  title?: string;
  missionId: string;
  scope: MissionFileScope;
  currentRelPath: string;
  isExternalFile?: boolean;
  liveMode: boolean;
}> = React.memo(
  ({ src, alt, title, missionId, scope, currentRelPath, isExternalFile = false, liveMode }) => {
    const isExternalUrl = /^https?:\/\//i.test(src.trim());
    const widthHint = parseMarkdownImageWidthTitle(title);
    const noteCacheKey = `${missionId}|${scope}|${isExternalFile ? 'ext' : 'sb'}|${currentRelPath}`;
    const imgCacheKey = `${noteCacheKey}|${src}`;

    const candidates = useMemo(() => {
      if (isExternalUrl) return [];
      const base = buildImageCandidatePaths(src, currentRelPath, isExternalFile);
      const preferred: string[] = [];
      const seen = new Set<string>();
      const push = (p: string | undefined) => {
        if (p && !seen.has(p)) {
          seen.add(p);
          preferred.push(p);
        }
      };

      const remembered = resolvedCandidateCache.get(imgCacheKey);
      if (remembered) push(remembered);

      const hintedDir = noteAttachmentDirCache.get(noteCacheKey);
      if (hintedDir && !src.includes('/') && !src.includes('\\') && !src.startsWith('.')) {
        push(`${hintedDir}/${src.trim()}`);
      }

      for (const c of base) push(c);
      return preferred;
    }, [isExternalUrl, src, currentRelPath, isExternalFile, noteCacheKey, imgCacheKey]);

    const primaryPath = candidates[0] ?? null;
    const [blobUrl, setBlobUrl] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      if (isExternalUrl || !liveMode || candidates.length === 0) {
        setBlobUrl(null);
        setFailed(!isExternalUrl && candidates.length === 0);
        return;
      }

      const controller = new AbortController();
      let activeUrl: string | null = null;
      setFailed(false);

      // Immediate hit from raw Blob cache (e.g. toggling preview <-> source or parent re-render)
      const knownCandidate = resolvedCandidateCache.get(imgCacheKey);
      if (knownCandidate) {
        const blobKey = `${missionId}|${scope}|${isExternalFile ? 'ext' : 'sb'}|${knownCandidate}`;
        const cachedBlob = getCachedBlob(blobKey);
        if (cachedBlob) {
          activeUrl = URL.createObjectURL(cachedBlob);
          setBlobUrl(activeUrl);
          return () => {
            controller.abort();
            if (activeUrl) URL.revokeObjectURL(activeUrl);
          };
        }
      }

      setBlobUrl(null);

      (async () => {
        for (const candidate of candidates) {
          if (controller.signal.aborted) return;
          const blobKey = `${missionId}|${scope}|${isExternalFile ? 'ext' : 'sb'}|${candidate}`;
          const cachedBlob = getCachedBlob(blobKey);
          if (cachedBlob) {
            resolvedCandidateCache.set(imgCacheKey, candidate);
            activeUrl = URL.createObjectURL(cachedBlob);
            setBlobUrl(activeUrl);
            return;
          }
          const timed = buildTimedSignal(controller.signal, IMAGE_FETCH_TIMEOUT_MS);
          try {
            const blob = await daemonApi.fetchMissionFileImageBlob(
              missionId,
              scope,
              isExternalFile ? '' : candidate,
              timed.signal,
              isExternalFile ? candidate : undefined,
            );
            timed.cleanup();
            if (controller.signal.aborted) return;
            if (blob) {
              setCachedBlob(blobKey, blob);
              resolvedCandidateCache.set(imgCacheKey, candidate);
              const winDir = dirOfPath(candidate);
              if (winDir && !src.includes('/') && !src.includes('\\') && !src.startsWith('.')) {
                noteAttachmentDirCache.set(noteCacheKey, winDir);
              }
              activeUrl = URL.createObjectURL(blob);
              setBlobUrl(activeUrl);
              return;
            }
          } catch {
            timed.cleanup();
            if (controller.signal.aborted) return;
          }
        }
        if (!controller.signal.aborted) {
          setFailed(true);
        }
      })();

      return () => {
        controller.abort();
        if (activeUrl) {
          URL.revokeObjectURL(activeUrl);
        }
      };
    }, [
      isExternalUrl,
      isExternalFile,
      liveMode,
      missionId,
      scope,
      src,
      candidates,
      imgCacheKey,
      noteCacheKey,
    ]);

    const imgStyle = widthHint ? { maxWidth: `min(100%, ${widthHint}px)` } : undefined;

    if (isExternalUrl) {
      return (
        <img
          src={src}
          alt={alt ?? ''}
          title={widthHint ? undefined : title}
          style={imgStyle}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="my-3 max-w-full rounded-lg border border-hairline"
        />
      );
    }

    if (!primaryPath || failed) {
      return (
        <span className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-2.5 py-1.5 text-[12px] text-muted">
          <ImageOff className="h-3.5 w-3.5 shrink-0" />
          <span>{alt || src}（图片不可用或超出当前目录范围）</span>
        </span>
      );
    }

    if (!blobUrl) {
      return (
        <span className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated/60 px-2.5 py-1.5 text-[12px] text-muted">
          正在加载图片 {alt || primaryPath}…
        </span>
      );
    }

    return (
      <img
        src={blobUrl}
        alt={alt ?? ''}
        title={widthHint ? undefined : title}
        style={imgStyle}
        className="my-3 max-w-full rounded-lg border border-hairline bg-surface"
      />
    );
  },
);

const MarkdownCodeBlock: React.FC<{ language?: string; code: string }> = ({
  language,
  code,
}) => {
  const [copied, setCopied] = useState(false);
  const safeHtml = highlightCodeToSafeHtml(code, language);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="muho-hljs my-3 overflow-hidden rounded-xl border border-hairline bg-surface">
      <div className="flex items-center justify-between border-b border-hairline bg-elevated/60 px-3 py-1.5">
        <span className="font-mono-code text-[11px] text-muted">
          {language || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-500" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto p-3.5 font-mono-code text-[12.5px] leading-[1.6]">
        <code dangerouslySetInnerHTML={{ __html: safeHtml }} />
      </pre>
    </div>
  );
};

function slugifyHeading(children: React.ReactNode): string {
  const text = extractText(children).trim().toLowerCase();
  return text
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

export const MarkdownFileViewer: React.FC<MarkdownFileViewerProps> = React.memo(
  ({
    content,
    missionId,
    scope,
    currentRelPath,
    isExternal = false,
    liveMode,
    anchor = null,
    anchorNonce = 0,
    onNavigateRelativeFile,
    onNavigateExternalFile,
  }) => {
    const normalizedContent = useMemo(() => convertObsidianImageEmbeds(content), [content]);

    // Keep latest callbacks in refs so ReactMarkdown's `components` map stays reference-stable
    // across parent re-renders (prevents unmounting & aborting in-flight image fetches over SSH).
    const onNavRelRef = useRef(onNavigateRelativeFile);
    onNavRelRef.current = onNavigateRelativeFile;
    const onNavExtRef = useRef(onNavigateExternalFile);
    onNavExtRef.current = onNavigateExternalFile;

    useEffect(() => {
      if (!anchor) return;
      const targetId = anchor.trim().toLowerCase();
      if (!targetId) return;
      const el = document.getElementById(targetId);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, [anchor, anchorNonce, content]);

    const markdownComponents = useMemo(() => {
      const handleExternalClick = async (href: string) => {
        if (!isSafeExternalHref(href)) return;
        if (isTauriDesktop() && /^https?:\/\//i.test(href)) {
          try {
            await invokeLocalOpenUrl(href);
            return;
          } catch {
            // Fallback to window.open
          }
        }
        window.open(href, '_blank', 'noopener,noreferrer');
      };

      return {
        h1: ({ children }: { children?: React.ReactNode }) => (
          <h1 id={slugifyHeading(children)}>{children}</h1>
        ),
        h2: ({ children }: { children?: React.ReactNode }) => (
          <h2 id={slugifyHeading(children)}>{children}</h2>
        ),
        h3: ({ children }: { children?: React.ReactNode }) => (
          <h3 id={slugifyHeading(children)}>{children}</h3>
        ),
        h4: ({ children }: { children?: React.ReactNode }) => (
          <h4 id={slugifyHeading(children)}>{children}</h4>
        ),
        table: ({ children }: { children?: React.ReactNode }) => (
          <div className="my-3 overflow-x-auto rounded-lg border border-hairline">
            <table className="!my-0 border-0">{children}</table>
          </div>
        ),
        pre: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
        code: ({ className, children }: { className?: string; children?: React.ReactNode }) => {
          const langMatch = /language-([A-Za-z0-9_+-]+)/.exec(className ?? '');
          const text = String(children ?? '');
          const isBlock = Boolean(langMatch) || text.includes('\n');
          if (isBlock) {
            const codeContent = text.replace(/\n$/, '');
            const language = langMatch?.[1];
            if (isMermaidLanguage(language)) {
              return <MermaidDiagramBlock code={codeContent} />;
            }
            return <MarkdownCodeBlock language={language} code={codeContent} />;
          }
          return (
            <code className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[0.88em] text-primary">
              {children}
            </code>
          );
        },
        a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
          const rawHref = (href ?? '').trim();
          if (!rawHref) {
            return <span>{children}</span>;
          }
          if (rawHref.startsWith('#')) {
            const decodedAnchor = extractHrefAnchor(rawHref) ?? rawHref.slice(1);
            const targetId = decodedAnchor.trim().toLowerCase();
            return (
              <a
                href={rawHref}
                onClick={(e) => {
                  e.preventDefault();
                  const el = document.getElementById(targetId);
                  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
                className="text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
              >
                {children}
              </a>
            );
          }
          if (isSafeExternalHref(rawHref)) {
            return (
              <a
                href={rawHref}
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void handleExternalClick(rawHref);
                }}
                className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
              >
                <span>{children}</span>
                <ExternalLink className="inline h-3 w-3 shrink-0 opacity-70" />
              </a>
            );
          }
          const targetAnchor = extractHrefAnchor(rawHref);
          if (isExternal) {
            const extTarget = resolveRelativeExternalPath(currentRelPath, rawHref);
            if (extTarget && onNavExtRef.current) {
              return (
                <a
                  href={`#${encodeURIComponent(extTarget)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavExtRef.current?.(extTarget, targetAnchor);
                  }}
                  title={`在文件查看器中打开外部文件 ${extTarget}`}
                  className="text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
                >
                  {children}
                </a>
              );
            }
          } else {
            const relTarget = resolveRelativeSandboxPath(currentRelPath, rawHref);
            if (relTarget) {
              return (
                <a
                  href={`#${encodeURIComponent(relTarget)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavRelRef.current(relTarget, targetAnchor);
                  }}
                  title={`在文件查看器中打开 ${relTarget}`}
                  className="text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
                >
                  {children}
                </a>
              );
            }
          }
          return <span className="text-secondary">{children}</span>;
        },
        img: ({ src, alt, title }: { src?: string; alt?: string; title?: string }) => {
          const rawSrc = (src ?? '').trim();
          if (!rawSrc) return null;
          return (
            <SandboxedMarkdownImage
              src={rawSrc}
              alt={alt}
              title={title}
              missionId={missionId}
              scope={scope}
              currentRelPath={currentRelPath}
              isExternalFile={isExternal}
              liveMode={liveMode}
            />
          );
        },
      };
    }, [missionId, scope, currentRelPath, isExternal, liveMode]);

    return (
      <div className="h-full w-full overflow-y-auto bg-canvas px-6 py-6 sm:px-10">
        <article className="muho-md-prose mx-auto max-w-[860px]">
          <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={markdownComponents}>
            {normalizedContent}
          </ReactMarkdown>
        </article>
      </div>
    );
  },
);
