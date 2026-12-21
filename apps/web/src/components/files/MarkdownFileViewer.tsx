import React, { useEffect, useMemo, useState } from 'react';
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

const SandboxedMarkdownImage: React.FC<{
  src: string;
  alt?: string;
  title?: string;
  missionId: string;
  scope: MissionFileScope;
  currentRelPath: string;
  isExternalFile?: boolean;
  liveMode: boolean;
}> = ({ src, alt, title, missionId, scope, currentRelPath, isExternalFile = false, liveMode }) => {
  const isExternalUrl = /^https?:\/\//i.test(src.trim());
  const widthHint = parseMarkdownImageWidthTitle(title);
  const candidates = useMemo(
    () =>
      isExternalUrl ? [] : buildImageCandidatePaths(src, currentRelPath, isExternalFile),
    [isExternalUrl, src, currentRelPath, isExternalFile],
  );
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
    setBlobUrl(null);
    setFailed(false);

    (async () => {
      for (const candidate of candidates) {
        if (controller.signal.aborted) return;
        try {
          const blob = await daemonApi.fetchMissionFileImageBlob(
            missionId,
            scope,
            isExternalFile ? '' : candidate,
            controller.signal,
            isExternalFile ? candidate : undefined,
          );
          if (controller.signal.aborted) return;
          if (blob) {
            activeUrl = URL.createObjectURL(blob);
            setBlobUrl(activeUrl);
            return;
          }
        } catch {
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
  }, [isExternalUrl, isExternalFile, liveMode, missionId, scope, candidates]);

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
};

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

export const MarkdownFileViewer: React.FC<MarkdownFileViewerProps> = ({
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

  useEffect(() => {
    if (!anchor) return;
    const targetId = anchor.trim().toLowerCase();
    if (!targetId) return;
    const el = document.getElementById(targetId);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [anchor, anchorNonce, content]);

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

  return (
    <div className="h-full w-full overflow-y-auto bg-canvas px-6 py-6 sm:px-10">
      <article className="muho-md-prose mx-auto max-w-[860px]">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => <h1 id={slugifyHeading(children)}>{children}</h1>,
            h2: ({ children }) => <h2 id={slugifyHeading(children)}>{children}</h2>,
            h3: ({ children }) => <h3 id={slugifyHeading(children)}>{children}</h3>,
            h4: ({ children }) => <h4 id={slugifyHeading(children)}>{children}</h4>,
            table: ({ children }) => (
              <div className="my-3 overflow-x-auto rounded-lg border border-hairline">
                <table className="!my-0 border-0">{children}</table>
              </div>
            ),
            pre: ({ children }) => <>{children}</>,
            code: ({ className, children }) => {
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
            a: ({ href, children }) => {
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
                if (extTarget && onNavigateExternalFile) {
                  return (
                    <a
                      href={`#${encodeURIComponent(extTarget)}`}
                      onClick={(e) => {
                        e.preventDefault();
                        onNavigateExternalFile(extTarget, targetAnchor);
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
                        onNavigateRelativeFile(relTarget, targetAnchor);
                      }}
                      title={`在文件查看器中打开 ${relTarget}`}
                      className="text-sky-600 dark:text-sky-400 underline decoration-sky-500/35 underline-offset-2 hover:decoration-sky-500 cursor-pointer"
                    >
                      {children}
                    </a>
                  );
                }
              }
              // Block unsafe schemes (javascript:, data:, vbscript:) or out-of-sandbox paths
              return <span className="text-secondary">{children}</span>;
            },
            img: ({ src, alt, title }) => {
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
          }}
        >
          {normalizedContent}
        </ReactMarkdown>
      </article>
    </div>
  );
};
