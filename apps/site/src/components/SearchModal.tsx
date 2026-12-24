import { ArrowRight, FileText, Hash, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from '../types';
import { navigateTo } from '../lib/base';
import { getCopy } from '../lib/copy';
import { getDocsCatalog } from '../lib/docsLoader';

interface SearchModalProps {
  open: boolean;
  locale: Locale;
  onClose: () => void;
}

interface SearchHit {
  id: string;
  slug: string;
  hash?: string;
  title: string;
  section: string;
  snippet: string;
  isHeading: boolean;
  score: number;
}

function buildSnippet(text: string, queryLower: string): string {
  const idx = text.toLowerCase().indexOf(queryLower);
  if (idx < 0) return text.slice(0, 120);
  const start = Math.max(0, idx - 36);
  const end = Math.min(text.length, idx + queryLower.length + 74);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

export function SearchModal({ open, locale, onClose }: SearchModalProps) {
  const copy = getCopy(locale);
  const catalog = useMemo(() => getDocsCatalog(locale), [locale]);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const results = useMemo<SearchHit[]>(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return catalog.pages.slice(0, 8).map((page) => ({
        id: `page:${page.slug}`,
        slug: page.slug,
        title: page.title,
        section: page.groupTitle,
        snippet: page.description || page.plainText.slice(0, 110),
        isHeading: false,
        score: 1,
      }));
    }

    const hits: SearchHit[] = [];
    for (const page of catalog.pages) {
      const titleLower = page.title.toLowerCase();
      const descLower = page.description.toLowerCase();
      const textLower = page.plainText.toLowerCase();

      if (titleLower.includes(trimmed)) {
        hits.push({
          id: `page:${page.slug}`,
          slug: page.slug,
          title: page.title,
          section: page.groupTitle,
          snippet: page.description || buildSnippet(page.plainText, trimmed),
          isHeading: false,
          score: titleLower.startsWith(trimmed) ? 100 : 80,
        });
      } else if (descLower.includes(trimmed) || textLower.includes(trimmed)) {
        hits.push({
          id: `page:${page.slug}`,
          slug: page.slug,
          title: page.title,
          section: page.groupTitle,
          snippet: buildSnippet(descLower.includes(trimmed) ? page.description : page.plainText, trimmed),
          isHeading: false,
          score: descLower.includes(trimmed) ? 55 : 40,
        });
      }

      for (const heading of page.headings) {
        const headingLower = heading.text.toLowerCase();
        if (headingLower.includes(trimmed)) {
          hits.push({
            id: `heading:${page.slug}#${heading.id}`,
            slug: page.slug,
            hash: heading.id,
            title: heading.text,
            section: `${page.groupTitle} / ${page.title}`,
            snippet: buildSnippet(page.plainText, trimmed),
            isHeading: true,
            score: headingLower.startsWith(trimmed) ? 75 : 60,
          });
        }
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, 16);
  }, [catalog.pages, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, locale]);

  if (!open) return null;

  const openHit = (hit: SearchHit) => {
    onClose();
    navigateTo({ kind: 'docs', slug: hit.slug, hash: hit.hash });
    if (hit.hash) {
      window.setTimeout(() => {
        const el = document.getElementById(hit.hash ?? '');
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0 });
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((prev) => (results.length > 0 ? (prev + 1) % results.length : 0));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((prev) => (results.length > 0 ? (prev - 1 + results.length) % results.length : 0));
      return;
    }
    if (event.key === 'Enter') {
      const target = results[selectedIndex];
      if (target) {
        event.preventDefault();
        openHit(target);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] px-4 bg-black/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={copy.nav.search}
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        className="w-full max-w-xl rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 h-13 border-b border-[var(--border-hairline)]">
          <Search className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={copy.docs.searchPlaceholder}
            className="flex-1 bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] text-sm focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 inline-flex items-center justify-center rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto py-2">
          {results.length === 0 ? (
            <div className="px-5 py-10 text-center site-sm text-[var(--ink-muted)]">
              {query.trim() ? copy.docs.searchNoResults : copy.docs.searchEmpty}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border-hairline)]">
              {results.map((hit, idx) => {
                const active = idx === selectedIndex;
                return (
                  <li key={hit.id}>
                    <button
                      type="button"
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => openHit(hit)}
                      className={`w-full text-left px-4 py-3 flex items-start gap-3 transition-[background-color] duration-100 cursor-pointer ${
                        active ? 'bg-[var(--bg-surface)]' : 'bg-transparent'
                      }`}
                    >
                      <span className="mt-0.5 text-[var(--ink-muted)] shrink-0">
                        {hit.isHeading ? <Hash className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-[var(--ink-primary)] truncate">
                            {hit.title}
                          </span>
                          <span className="text-[0.8125rem] text-[var(--ink-muted)] shrink-0">
                            {hit.section}
                          </span>
                        </div>
                        {hit.snippet && (
                          <p className="mt-0.5 text-[0.8125rem] text-[var(--ink-muted)] line-clamp-2">
                            {hit.snippet}
                          </p>
                        )}
                      </div>
                      <ArrowRight
                        className={`w-4 h-4 mt-0.5 shrink-0 transition-[opacity] duration-100 ${
                          active ? 'opacity-100 text-[var(--accent)]' : 'opacity-0'
                        }`}
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[0.8125rem] text-[var(--ink-muted)]">
          {copy.docs.searchHint}
        </div>
      </div>
    </div>
  );
}
