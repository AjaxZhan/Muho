import { tr, useLanguage } from '../../i18n';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  ImageOff,
  Info,
  Lightbulb,
  MessageSquareWarning,
  OctagonAlert,
} from 'lucide-react';
import { daemonApi } from '../../api/daemonClient';
import { MissionFileScope } from '../../types/muho';
import { invokeLocalOpenUrl, isTauriDesktop } from '../../utils/desktopBridge';
import {
  extractHrefAnchor,
  isSafeExternalHref,
  resolveRelativeExternalPath,
  resolveRelativeSandboxPath,
} from '../../utils/fileSandbox';
import { isDarkTheme } from '../ThemePicker';
import { highlightCodeToSafeHtml } from './highlightEngine';
import {
  type GithubAlertKind,
  MARKDOWN_SANITIZE_SCHEMA,
  type PictureSourceDescriptor,
  isBadgeOrIconImage,
  isSvgImageSrc,
  matchesGithubThemeFragment,
  parseGithubAlertFromBlockquote,
  parseSafeHtmlDimension,
  sanitizeAlignAttr,
  sanitizeSvgForImageBlob,
  selectPictureSourceSrc,
} from './markdownHtmlUtils';
import {
  buildImageCandidatePaths,
  convertObsidianImageEmbeds,
  parseMarkdownImageWidthTitle,
} from './markdownImageUtils';
import {
  type MarkdownScrollStore,
  SCROLL_RESTORE_TIMEOUT_MS,
  SCROLL_RESTORE_TOLERANCE_PX,
  buildMarkdownScrollKey,
  defaultMarkdownScrollStore,
  isScrollInterruptKey,
  shouldIgnoreScrollEvent,
} from './markdownScrollStore';
import { MermaidDiagramBlock, useDocumentTheme } from './MermaidDiagramBlock';
import { isMermaidLanguage } from './mermaidRenderer';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface MarkdownFileViewerProps {
  content: string;
  imageCache?: MarkdownImageCache;
  missionId: string;
  scope: MissionFileScope;
  currentRelPath: string;
  isExternal?: boolean;
  liveMode: boolean;
  active?: boolean;
  anchor?: string | null;
  anchorNonce?: number;
  scrollStore?: MarkdownScrollStore;
  onNavigateRelativeFile: (relPath: string, anchor?: string) => void;
  onNavigateExternalFile?: (absPath: string, anchor?: string) => void;
}

type ReactMarkdownProps = React.ComponentProps<typeof ReactMarkdown>;

interface MarkdownImgProps {
  src?: string;
  alt?: string;
  title?: string;
  width?: string | number;
  height?: string | number;
  align?: string;
}

interface MarkdownHeadingProps {
  id?: string;
  align?: string;
  children?: React.ReactNode;
}

const REMARK_PLUGINS: ReactMarkdownProps['remarkPlugins'] = [remarkGfm];
const REHYPE_PLUGINS: ReactMarkdownProps['rehypePlugins'] = [
  rehypeRaw,
  [rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA],
];
const IMAGE_FETCH_TIMEOUT_MS = 25_000;
const MAX_IMAGE_BLOB_CACHE = 32;

const GITHUB_ALERT_META: Record<
  GithubAlertKind,
  { label: string; Icon: React.ComponentType<{ className?: string }>; className: string }
> = {
  note: { label: 'Note', Icon: Info, className: 'muho-gh-alert-note' },
  tip: { label: 'Tip', Icon: Lightbulb, className: 'muho-gh-alert-tip' },
  important: {
    label: 'Important',
    Icon: MessageSquareWarning,
    className: 'muho-gh-alert-important',
  },
  warning: { label: 'Warning', Icon: AlertTriangle, className: 'muho-gh-alert-warning' },
  caution: { label: 'Caution', Icon: OctagonAlert, className: 'muho-gh-alert-caution' },
};

// One cache per loaded document. Source/preview toggles can reuse large SSH
// downloads, but a previous load cannot populate the next one's cache.
export class MarkdownImageCache {
  readonly resolvedPaths = new Map<string, string>();
  attachmentDir?: string;
  private readonly blobs = new Map<string, Blob>();

  get(path: string): Blob | undefined {
    const blob = this.blobs.get(path);
    if (blob) {
      this.blobs.delete(path);
      this.blobs.set(path, blob);
    }
    return blob;
  }

  set(path: string, blob: Blob): void {
    if (blob.size > 8 * 1024 * 1024) return;
    this.blobs.delete(path);
    this.blobs.set(path, blob);
    if (this.blobs.size > MAX_IMAGE_BLOB_CACHE) {
      const oldest = this.blobs.keys().next().value;
      if (oldest !== undefined) this.blobs.delete(oldest);
    }
  }
}

function dirOfPath(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(0, idx) : '';
}

function findAnchorElement(targetId: string): HTMLElement | null {
  if (typeof document === 'undefined' || !targetId) return null;
  return (
    document.getElementById(targetId) ??
    document.getElementById(`user-content-${targetId}`)
  );
}

function hasImageElement(node: React.ReactNode): boolean {
  let found = false;
  React.Children.forEach(node, (child) => {
    if (found || !React.isValidElement<{ children?: React.ReactNode }>(child)) return;
    if (child.type === 'img' || child.type === 'picture') {
      found = true;
      return;
    }
    const typeName =
      typeof child.type === 'function'
        ? (child.type as { displayName?: string; name?: string }).displayName ??
          (child.type as { name?: string }).name ??
          ''
        : '';
    if (typeName === 'MarkdownImg' || typeName === 'MarkdownPicture') {
      found = true;
      return;
    }
    if (child.props.children && hasImageElement(child.props.children)) {
      found = true;
    }
  });
  return found;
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
  cache: MarkdownImageCache;
  src: string;
  alt?: string;
  title?: string;
  width?: string | number;
  height?: string | number;
  align?: string;
  isDark: boolean;
  missionId: string;
  scope: MissionFileScope;
  currentRelPath: string;
  isExternalFile?: boolean;
  liveMode: boolean;
}> = React.memo(
  ({
    cache,
    src,
    alt,
    title,
    width,
    height,
    align,
    isDark,
    missionId,
    scope,
    currentRelPath,
    isExternalFile = false,
    liveMode,
  }) => {
    const visibleForTheme = matchesGithubThemeFragment(src, isDark);
    const isExternalUrl = /^https?:\/\//i.test(src.trim());
    const widthHint = parseMarkdownImageWidthTitle(title);
    const parsedWidth = parseSafeHtmlDimension(width);
    const parsedHeight = parseSafeHtmlDimension(height);
    const safeAlign = sanitizeAlignAttr(align);
    const badgeOrIcon = isBadgeOrIconImage(src, parsedWidth?.px, parsedHeight?.px);

    const candidates = useMemo(() => {
      if (!visibleForTheme || isExternalUrl) return [];
      const base = buildImageCandidatePaths(src, currentRelPath, isExternalFile);
      const preferred: string[] = [];
      const seen = new Set<string>();
      const push = (p: string | undefined) => {
        if (p && !seen.has(p)) {
          seen.add(p);
          preferred.push(p);
        }
      };

      push(cache.resolvedPaths.get(src));

      const hintedDir = cache.attachmentDir;
      if (hintedDir && !src.includes('/') && !src.includes('\\') && !src.startsWith('.')) {
        push(`${hintedDir}/${src.trim()}`);
      }

      for (const c of base) push(c);
      return preferred;
    }, [visibleForTheme, isExternalUrl, src, currentRelPath, isExternalFile, cache]);

    const primaryPath = candidates[0] ?? null;
    const [blobUrl, setBlobUrl] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      if (!visibleForTheme || isExternalUrl || !liveMode || candidates.length === 0) {
        setBlobUrl(null);
        setFailed(visibleForTheme && !isExternalUrl && candidates.length === 0);
        return;
      }

      const controller = new AbortController();
      let activeUrl: string | null = null;
      setFailed(false);

      setBlobUrl(null);

      (async () => {
        for (const candidate of candidates) {
          if (controller.signal.aborted) return;
          const cachedBlob = cache.get(candidate);
          if (cachedBlob) {
            cache.resolvedPaths.set(src, candidate);
            activeUrl = URL.createObjectURL(cachedBlob);
            setBlobUrl(activeUrl);
            return;
          }
          const timed = buildTimedSignal(controller.signal, IMAGE_FETCH_TIMEOUT_MS);
          try {
            let blob: Blob | null = null;
            if (isSvgImageSrc(candidate)) {
              const fileRes = await daemonApi.readMissionFile(
                missionId,
                scope,
                isExternalFile ? '' : candidate,
                {
                  signal: timed.signal,
                  externalPath: isExternalFile ? candidate : undefined,
                },
              );
              if (fileRes.status === 'ok' && typeof fileRes.content === 'string') {
                const safeSvg = sanitizeSvgForImageBlob(fileRes.content);
                if (safeSvg) {
                  blob = new Blob([safeSvg], { type: 'image/svg+xml;charset=utf-8' });
                }
              }
            } else {
              blob = await daemonApi.fetchMissionFileImageBlob(
                missionId,
                scope,
                isExternalFile ? '' : candidate,
                timed.signal,
                isExternalFile ? candidate : undefined,
              );
            }
            timed.cleanup();
            if (controller.signal.aborted) return;
            if (blob) {
              cache.set(candidate, blob);
              cache.resolvedPaths.set(src, candidate);
              const winDir = dirOfPath(candidate);
              if (winDir && !src.includes('/') && !src.includes('\\') && !src.startsWith('.')) {
                cache.attachmentDir = winDir;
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
      visibleForTheme,
      isExternalUrl,
      isExternalFile,
      liveMode,
      missionId,
      scope,
      src,
      candidates,
      cache,
    ]);

    if (!visibleForTheme) {
      return null;
    }

    const imgStyle: React.CSSProperties = {};
    if (parsedWidth) {
      imgStyle.width = parsedWidth.css;
      imgStyle.maxWidth = '100%';
    } else if (widthHint) {
      imgStyle.maxWidth = `min(100%, ${widthHint}px)`;
    }
    if (parsedHeight) {
      imgStyle.height = parsedHeight.css;
    } else if (parsedWidth) {
      imgStyle.height = 'auto';
    }
    if (safeAlign === 'left') {
      imgStyle.float = 'left';
      imgStyle.marginRight = '1rem';
    } else if (safeAlign === 'right') {
      imgStyle.float = 'right';
      imgStyle.marginLeft = '1rem';
    }
    const finalStyle = Object.keys(imgStyle).length > 0 ? imgStyle : undefined;
    const imgClassName = badgeOrIcon
      ? 'inline-block max-w-full align-middle'
      : 'my-2 inline-block max-w-full rounded-lg border border-hairline bg-surface align-middle';

    if (isExternalUrl) {
      return (
        <img
          src={src}
          alt={alt ?? ''}
          title={widthHint ? undefined : title}
          style={finalStyle}
          loading="lazy"
          referrerPolicy="no-referrer"
          className={
            badgeOrIcon
              ? 'inline-block max-w-full align-middle'
              : 'my-2 inline-block max-w-full rounded-lg border border-hairline align-middle'
          }
        />
      );
    }

    if (!primaryPath || failed) {
      return (
        <span className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-2.5 py-1.5 text-[12px] text-muted">
          <ImageOff className="h-3.5 w-3.5 shrink-0" />
          <span>{alt || src}{tr('（图片不可用或超出当前目录范围）')}</span>
        </span>
      );
    }

    if (!blobUrl) {
      return (
        <span className="my-2 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated/60 px-2.5 py-1.5 text-[12px] text-muted">
          {tr('正在加载图片')} {alt || primaryPath}…
        </span>
      );
    }

    return (
      <img
        src={blobUrl}
        alt={alt ?? ''}
        title={widthHint ? undefined : title}
        style={finalStyle}
        className={imgClassName}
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
    <div className="muho-hljs my-3 overflow-hidden rounded-xl border border-hairline bg-surface text-left">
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
    imageCache,
    missionId,
    scope,
    currentRelPath,
    isExternal = false,
    liveMode,
    active = true,
    anchor = null,
    anchorNonce = 0,
    scrollStore,
    onNavigateRelativeFile,
    onNavigateExternalFile,
  }) => {
    const activeTheme = useDocumentTheme();
    const isDark = isDarkTheme(activeTheme);
    const { locale } = useLanguage();
    const normalizedContent = useMemo(() => convertObsidianImageEmbeds(content), [content]);
    const store = scrollStore ?? defaultMarkdownScrollStore;
    const docKey = useMemo(
      () => buildMarkdownScrollKey(missionId, scope, currentRelPath, isExternal),
      [missionId, scope, currentRelPath, isExternal],
    );

    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const articleRef = useRef<HTMLElement>(null);
    const activeDocKeyRef = useRef<string>(docKey);
    const activeRef = useRef<boolean>(active);
    activeRef.current = active;
    const prevActiveRef = useRef<boolean>(active);
    const lastRestoredDocKeyRef = useRef<string | null>(null);
    const pendingRestoreRef = useRef<{
      key: string;
      targetTop: number;
      cleanup: () => void;
    } | null>(null);

    const cancelPendingRestore = useCallback(() => {
      const pending = pendingRestoreRef.current;
      if (!pending) return;
      pendingRestoreRef.current = null;
      pending.cleanup();
    }, []);

    const applyScrollRestore = useCallback(
      (key: string, targetTop: number) => {
        cancelPendingRestore();
        const container = scrollContainerRef.current;
        if (!container) return;

        const safeTarget = Math.max(0, Math.round(targetTop));
        container.scrollTop = safeTarget;

        if (
          safeTarget === 0 ||
          Math.abs(container.scrollTop - safeTarget) <= SCROLL_RESTORE_TOLERANCE_PX
        ) {
          return;
        }

        // Content may still be expanding asynchronously (e.g. local images over SSH or Mermaid SVGs).
        // Retry restoring as the article resizes, stopping immediately on user interaction or timeout.
        let observer: ResizeObserver | null = null;
        let timer: number | null = null;
        let settled = false;

        const cleanup = () => {
          if (settled) return;
          settled = true;
          observer?.disconnect();
          observer = null;
          if (timer !== null && typeof window !== 'undefined') {
            window.clearTimeout(timer);
            timer = null;
          }
          container.removeEventListener('wheel', onUserInterrupt);
          container.removeEventListener('touchstart', onUserInterrupt);
          container.removeEventListener('pointerdown', onUserInterrupt);
          container.removeEventListener('mousedown', onUserInterrupt);
          container.removeEventListener('keydown', onKeyInterrupt);
        };

        const finish = () => {
          if (pendingRestoreRef.current?.key === key) {
            pendingRestoreRef.current = null;
          }
          cleanup();
        };

        const onUserInterrupt = () => {
          finish();
        };

        const onKeyInterrupt = (event: KeyboardEvent) => {
          if (isScrollInterruptKey(event.key)) {
            finish();
          }
        };

        const tryApply = () => {
          if (settled || activeDocKeyRef.current !== key || !activeRef.current) {
            finish();
            return;
          }
          container.scrollTop = safeTarget;
          if (Math.abs(container.scrollTop - safeTarget) <= SCROLL_RESTORE_TOLERANCE_PX) {
            finish();
          }
        };

        pendingRestoreRef.current = { key, targetTop: safeTarget, cleanup };

        container.addEventListener('wheel', onUserInterrupt, { passive: true });
        container.addEventListener('touchstart', onUserInterrupt, { passive: true });
        container.addEventListener('pointerdown', onUserInterrupt, { passive: true });
        container.addEventListener('mousedown', onUserInterrupt, { passive: true });
        container.addEventListener('keydown', onKeyInterrupt);

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => {
            tryApply();
          });
          if (articleRef.current) {
            observer.observe(articleRef.current);
          }
          observer.observe(container);
        }

        if (typeof window !== 'undefined') {
          timer = window.setTimeout(() => {
            finish();
          }, SCROLL_RESTORE_TIMEOUT_MS);
        }
      },
      [cancelPendingRestore],
    );

    useIsomorphicLayoutEffect(() => {
      const prevKey = activeDocKeyRef.current;
      activeDocKeyRef.current = docKey;
      const docChanged = lastRestoredDocKeyRef.current !== docKey;
      const becameActive = !prevActiveRef.current && active;
      prevActiveRef.current = active;

      if (!active) {
        cancelPendingRestore();
        if (docChanged) {
          lastRestoredDocKeyRef.current = null;
        }
        return;
      }

      if (!docChanged && !becameActive) {
        return;
      }

      lastRestoredDocKeyRef.current = docKey;
      const container = scrollContainerRef.current;
      if (!container) return;

      if (docChanged) {
        if (anchor && anchor.trim()) {
          // Explicit anchor navigation takes precedence over saved scroll position.
          // Reset to top on document switch so we never inherit the previous file's offset
          // if the target heading is absent in the new document.
          cancelPendingRestore();
          if (prevKey !== docKey) {
            container.scrollTop = 0;
          }
          return;
        }
        applyScrollRestore(docKey, store.get(docKey));
        return;
      }

      if (becameActive) {
        const savedTop = store.get(docKey);
        if (
          savedTop > 0 &&
          Math.abs(container.scrollTop - savedTop) > SCROLL_RESTORE_TOLERANCE_PX
        ) {
          applyScrollRestore(docKey, savedTop);
        }
      }
    }, [docKey, active, anchor, store, applyScrollRestore, cancelPendingRestore]);

    useEffect(() => {
      return () => {
        cancelPendingRestore();
      };
    }, [cancelPendingRestore]);

    const handleScroll = useCallback(
      (event: React.UIEvent<HTMLDivElement>) => {
        const el = event.currentTarget;
        if (shouldIgnoreScrollEvent(el, activeRef.current)) return;
        const currentKey = activeDocKeyRef.current;
        const pending = pendingRestoreRef.current;
        if (pending && pending.key === currentKey) {
          if (Math.abs(el.scrollTop - pending.targetTop) <= SCROLL_RESTORE_TOLERANCE_PX) {
            cancelPendingRestore();
          }
          return;
        }
        store.set(currentKey, el.scrollTop);
      },
      [cancelPendingRestore, store],
    );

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
      cancelPendingRestore();
      const el = findAnchorElement(targetId);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, [anchor, anchorNonce, content, cancelPendingRestore]);

    const markdownComponents = useMemo(() => {
      const cache = imageCache ?? new MarkdownImageCache();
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

      const PictureSource: React.FC<{ media?: string; srcSet?: string; srcset?: string }> = () =>
        null;

      const MarkdownImg: React.FC<MarkdownImgProps> = ({
        src,
        alt,
        title,
        width,
        height,
        align,
      }) => {
        const rawSrc = (src ?? '').trim();
        if (!rawSrc) return null;
        return (
          <SandboxedMarkdownImage
            cache={cache}
            src={rawSrc}
            alt={alt}
            title={title}
            width={width}
            height={height}
            align={align}
            isDark={isDark}
            missionId={missionId}
            scope={scope}
            currentRelPath={currentRelPath}
            isExternalFile={isExternal}
            liveMode={liveMode}
          />
        );
      };
      MarkdownImg.displayName = 'MarkdownImg';

      const MarkdownPicture: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
        const sources: PictureSourceDescriptor[] = [];
        let fallbackImgProps: MarkdownImgProps | null = null;

        for (const child of React.Children.toArray(children)) {
          if (!React.isValidElement(child)) continue;
          const props = child.props as Record<string, unknown>;
          if (child.type === PictureSource || child.type === 'source') {
            const srcSet =
              typeof props.srcSet === 'string'
                ? props.srcSet
                : typeof props.srcset === 'string'
                  ? props.srcset
                  : undefined;
            const media = typeof props.media === 'string' ? props.media : undefined;
            sources.push({ media, srcSet });
          } else if (child.type === MarkdownImg || child.type === 'img') {
            fallbackImgProps = props as MarkdownImgProps;
          }
        }

        const fallbackSrc = (fallbackImgProps?.src ?? '').trim();
        const selectedSrc = selectPictureSourceSrc(sources, fallbackSrc, isDark).trim();
        if (!selectedSrc) return null;

        const isPercentWidth =
          typeof fallbackImgProps?.width === 'string' &&
          fallbackImgProps.width.trim().endsWith('%');

        return (
          <picture className={isPercentWidth ? 'block w-full' : 'inline-block max-w-full'}>
            <SandboxedMarkdownImage
              cache={cache}
              src={selectedSrc}
              alt={fallbackImgProps?.alt}
              title={fallbackImgProps?.title}
              width={fallbackImgProps?.width}
              height={fallbackImgProps?.height}
              align={fallbackImgProps?.align}
              isDark={isDark}
              missionId={missionId}
              scope={scope}
              currentRelPath={currentRelPath}
              isExternalFile={isExternal}
              liveMode={liveMode}
            />
          </picture>
        );
      };
      MarkdownPicture.displayName = 'MarkdownPicture';

      const renderHeading =
        (Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6') =>
        ({ id, align, children }: MarkdownHeadingProps) => {
          const safeAlign = sanitizeAlignAttr(align);
          return (
            <Tag id={id || slugifyHeading(children)} style={safeAlign ? { textAlign: safeAlign } : undefined}>
              {children}
            </Tag>
          );
        };

      return {
        h1: renderHeading('h1'),
        h2: renderHeading('h2'),
        h3: renderHeading('h3'),
        h4: renderHeading('h4'),
        h5: renderHeading('h5'),
        h6: renderHeading('h6'),
        blockquote: ({ children }: { children?: React.ReactNode }) => {
          const alert = parseGithubAlertFromBlockquote(children);
          if (!alert) {
            return <blockquote>{children}</blockquote>;
          }
          const meta = GITHUB_ALERT_META[alert.kind];
          const Icon = meta.Icon;
          return (
            <div className={`muho-gh-alert ${meta.className}`} data-gh-alert={alert.kind}>
              <div className="muho-gh-alert-title">
                <Icon className="h-4 w-4 shrink-0" />
                <span>{meta.label}</span>
              </div>
              <div className="muho-gh-alert-body">{alert.children}</div>
            </div>
          );
        },
        table: ({ children }: { children?: React.ReactNode }) => (
          <div className="my-3 overflow-x-auto rounded-lg border border-hairline text-left">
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
        a: ({
          href,
          id,
          children,
        }: {
          href?: string;
          id?: string;
          children?: React.ReactNode;
        }) => {
          const rawHref = (href ?? '').trim();
          if (!rawHref) {
            return <span id={id}>{children}</span>;
          }
          if (rawHref.startsWith('#')) {
            const decodedAnchor = extractHrefAnchor(rawHref) ?? rawHref.slice(1);
            const targetId = decodedAnchor.trim().toLowerCase();
            return (
              <a
                href={rawHref}
                onClick={(e) => {
                  e.preventDefault();
                  cancelPendingRestore();
                  const el = findAnchorElement(targetId);
                  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
                className="text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
              >
                {children}
              </a>
            );
          }
          if (isSafeExternalHref(rawHref)) {
            const isBadgeLink = hasImageElement(children);
            return (
              <a
                href={rawHref}
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void handleExternalClick(rawHref);
                }}
                className={
                  isBadgeLink
                    ? 'inline-block align-middle cursor-pointer'
                    : 'text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer'
                }
              >
                {children}
                {!isBadgeLink && (
                  <ExternalLink className="ml-0.5 inline h-3 w-3 shrink-0 align-[-0.1em] opacity-70" />
                )}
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
                  title={tr('在文件查看器中打开外部文件 {0}', extTarget)}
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
                  title={tr('在文件查看器中打开 {0}', relTarget)}
                  className="text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
                >
                  {children}
                </a>
              );
            }
          }
          return <span className="text-secondary">{children}</span>;
        },
        source: PictureSource,
        picture: MarkdownPicture,
        img: MarkdownImg,
      };
    }, [
      locale,
      isDark,
      missionId,
      scope,
      currentRelPath,
      isExternal,
      liveMode,
      imageCache,
      cancelPendingRestore,
    ]);

    return (
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="h-full w-full overflow-y-auto bg-canvas px-6 py-6 sm:px-10"
      >
        <article ref={articleRef} className="muho-md-prose mx-auto max-w-[860px]">
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            components={markdownComponents}
          >
            {normalizedContent}
          </ReactMarkdown>
        </article>
      </div>
    );
  },
);
