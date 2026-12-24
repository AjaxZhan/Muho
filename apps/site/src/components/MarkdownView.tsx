import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import diff from 'highlight.js/lib/languages/diff';
import ini from 'highlight.js/lib/languages/ini';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdownLang from 'highlight.js/lib/languages/markdown';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import {
  AlertTriangle,
  Check,
  Copy,
  Flame,
  Info,
  Lightbulb,
  Link as LinkIcon,
  MessageSquareWarning,
} from 'lucide-react';
import {
  Children,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useState,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Locale, Theme } from '../types';
import { navigateTo } from '../lib/base';
import { getCopy } from '../lib/copy';
import {
  type AlertKind,
  detectAlertKind,
  rewriteDocImageSrc,
  rewriteDocLinkHref,
  slugifyHeading,
} from '../lib/markdown';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('zsh', bash);
hljs.registerLanguage('shell', shell);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('yml', yaml);
hljs.registerLanguage('json', json);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('tsx', typescript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('py', python);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('toml', ini);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('markdown', markdownLang);
hljs.registerLanguage('md', markdownLang);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('text', plaintext);
hljs.registerLanguage('plaintext', plaintext);

interface MarkdownViewProps {
  markdown: string;
  locale: Locale;
  theme: Theme;
  knownSlugs: ReadonlySet<string>;
}

function flattenText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(flattenText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return flattenText(node.props.children);
  }
  return '';
}

function CodeBlock({
  code,
  language,
  locale,
}: {
  code: string;
  language: string;
  locale: Locale;
}) {
  const copy = getCopy(locale);
  const [copied, setCopied] = useState(false);

  const normalizedLang = language.toLowerCase();
  let highlightedHtml: string;
  try {
    if (normalizedLang && hljs.getLanguage(normalizedLang)) {
      highlightedHtml = hljs.highlight(code, { language: normalizedLang }).value;
    } else {
      highlightedHtml = hljs.highlight(code, { language: 'plaintext' }).value;
    }
  } catch {
    highlightedHtml = code
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  };

  return (
    <div className="my-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-code)] overflow-hidden">
      <div className="flex items-center justify-between px-4 h-9 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/70">
        <span className="text-[0.8125rem] font-mono text-[var(--ink-muted)]">
          {language || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-[0.8125rem] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150 cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? copy.docs.copiedCode : copy.docs.copyCode}</span>
        </button>
      </div>
      <pre className="p-4 m-0 overflow-x-auto text-[0.875rem] leading-[1.65]">
        <code
          className="hljs font-mono"
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
      </pre>
    </div>
  );
}

const ALERT_STYLES: Record<
  AlertKind,
  { border: string; bg: string; titleColor: string; Icon: typeof Info }
> = {
  NOTE: {
    border: 'border-sky-500/35',
    bg: 'bg-sky-500/[0.06]',
    titleColor: 'text-sky-600 dark:text-sky-400',
    Icon: Info,
  },
  TIP: {
    border: 'border-emerald-500/35',
    bg: 'bg-emerald-500/[0.06]',
    titleColor: 'text-emerald-600 dark:text-emerald-400',
    Icon: Lightbulb,
  },
  IMPORTANT: {
    border: 'border-[var(--accent-border)]',
    bg: 'bg-[var(--accent-soft)]',
    titleColor: 'text-[var(--accent)]',
    Icon: MessageSquareWarning,
  },
  WARNING: {
    border: 'border-amber-500/40',
    bg: 'bg-amber-500/[0.07]',
    titleColor: 'text-amber-600 dark:text-amber-400',
    Icon: AlertTriangle,
  },
  CAUTION: {
    border: 'border-rose-500/40',
    bg: 'bg-rose-500/[0.07]',
    titleColor: 'text-rose-600 dark:text-rose-400',
    Icon: Flame,
  },
};

function stripAlertMarkerFromFirstParagraph(
  element: ReactElement<{ children?: ReactNode }>,
): ReactNode {
  const childArray = Children.toArray(element.props.children);
  if (childArray.length === 0) return null;

  let stripped = false;
  const nextChildren = childArray.map((child) => {
    if (!stripped && typeof child === 'string') {
      const cleaned = child.replace(/^\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*\n?/, '');
      stripped = true;
      return cleaned;
    }
    return child;
  });

  const nonEmpty = nextChildren.filter((c) => !(typeof c === 'string' && c.length === 0));
  if (nonEmpty.length === 0) return null;
  return cloneElement(element, {}, ...nonEmpty);
}

export function MarkdownView({ markdown, locale, theme, knownSlugs }: MarkdownViewProps) {
  const copy = getCopy(locale);
  const headingCounts = new Map<string, number>();

  const nextHeadingId = (text: string): string => {
    const base = slugifyHeading(text);
    const seen = headingCounts.get(base) ?? 0;
    headingCounts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
  };

  const components: Components = {
    h2({ children }) {
      const text = flattenText(children);
      const id = nextHeadingId(text);
      return (
        <h2 id={id} className="group flex items-center gap-2">
          <span>{children}</span>
          <a
            href={`#${id}`}
            aria-label={text}
            className="opacity-0 group-hover:opacity-100 text-[var(--ink-muted)] hover:text-[var(--accent)] no-underline transition-[opacity,color] duration-150"
          >
            <LinkIcon className="w-4 h-4" />
          </a>
        </h2>
      );
    },
    h3({ children }) {
      const text = flattenText(children);
      const id = nextHeadingId(text);
      return (
        <h3 id={id} className="group flex items-center gap-2">
          <span>{children}</span>
          <a
            href={`#${id}`}
            aria-label={text}
            className="opacity-0 group-hover:opacity-100 text-[var(--ink-muted)] hover:text-[var(--accent)] no-underline transition-[opacity,color] duration-150"
          >
            <LinkIcon className="w-3.5 h-3.5" />
          </a>
        </h3>
      );
    },
    a({ href, children }) {
      const resolved = rewriteDocLinkHref(href, knownSlugs);
      if (resolved.external) {
        return (
          <a href={resolved.href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      }
      return (
        <a
          href={resolved.href}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
              return;
            }
            if (resolved.docSlug) {
              event.preventDefault();
              navigateTo({ kind: 'docs', slug: resolved.docSlug, hash: resolved.hash });
              if (resolved.hash) {
                window.setTimeout(() => {
                  const el = document.getElementById(resolved.hash ?? '');
                  if (el) el.scrollIntoView({ behavior: 'smooth' });
                }, 60);
              } else {
                window.scrollTo({ top: 0 });
              }
            } else if (resolved.hash) {
              const targetEl = document.getElementById(resolved.hash);
              if (targetEl) {
                event.preventDefault();
                targetEl.scrollIntoView({ behavior: 'smooth' });
              }
            }
          }}
        >
          {children}
        </a>
      );
    },
    img({ src, alt }) {
      const rewritten = rewriteDocImageSrc(src, theme);
      return <img src={rewritten} alt={alt ?? ''} loading="lazy" />;
    },
    pre({ children }) {
      const childArray = Children.toArray(children);
      const first = childArray[0];
      if (isValidElement<{ className?: string; children?: ReactNode }>(first)) {
        const className = first.props.className ?? '';
        const langMatch = /language-([^\s]+)/.exec(className);
        const language = langMatch?.[1] ?? '';
        const rawCode = flattenText(first.props.children).replace(/\n$/, '');
        return <CodeBlock code={rawCode} language={language} locale={locale} />;
      }
      return <pre>{children}</pre>;
    },
    blockquote({ children }) {
      const items = Children.toArray(children).filter(
        (child) => !(typeof child === 'string' && child.trim().length === 0),
      );
      const firstItem = items[0];
      if (isValidElement<{ children?: ReactNode }>(firstItem)) {
        const firstText = flattenText(firstItem.props.children);
        const detected = detectAlertKind(firstText);
        if (detected) {
          const style = ALERT_STYLES[detected.kind];
          const Icon = style.Icon;
          const cleanedFirst = stripAlertMarkerFromFirstParagraph(firstItem);
          const rest = items.slice(1);
          return (
            <div
              className={`my-5 rounded-xl border ${style.border} ${style.bg} px-4 py-3.5 text-[0.9375rem] leading-[1.65]`}
            >
              <div className={`flex items-center gap-2 font-semibold mb-1.5 ${style.titleColor}`}>
                <Icon className="w-4 h-4 shrink-0" />
                <span>{copy.docs.alerts[detected.kind]}</span>
              </div>
              <div className="space-y-2 text-[var(--ink-secondary)] [&>p:last-child]:mb-0">
                {cleanedFirst}
                {rest}
              </div>
            </div>
          );
        }
      }
      return <blockquote>{children}</blockquote>;
    },
  };

  return (
    <div className="muho-prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
