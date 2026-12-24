import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Menu,
  PencilLine,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { DocDocument, Locale, Theme } from '../types';
import { MarkdownView } from '../components/MarkdownView';
import { buildHref, GITHUB_REPO_URL, navigateTo } from '../lib/base';
import { getCopy } from '../lib/copy';
import { getDocsCatalog } from '../lib/docsLoader';

interface DocsPageProps {
  slug: string;
  hash?: string;
  theme: Theme;
  locale: Locale;
}

export function DocsPage({ slug, hash, theme, locale }: DocsPageProps) {
  const copy = getCopy(locale);
  const catalog = useMemo(() => getDocsCatalog(locale), [locale]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [activeHeadingId, setActiveHeadingId] = useState<string>('');

  const activeDoc: DocDocument | undefined =
    catalog.bySlug.get(slug) ?? catalog.pages[0];

  const activeIndex = activeDoc
    ? catalog.pages.findIndex((p) => p.slug === activeDoc.slug)
    : -1;
  const prevDoc = activeIndex > 0 ? catalog.pages[activeIndex - 1] : undefined;
  const nextDoc =
    activeIndex >= 0 && activeIndex < catalog.pages.length - 1
      ? catalog.pages[activeIndex + 1]
      : undefined;

  useEffect(() => {
    setDrawerOpen(false);
  }, [slug, locale]);

  useEffect(() => {
    if (hash) {
      window.setTimeout(() => {
        const el = document.getElementById(hash);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 40);
    }
  }, [slug, hash]);

  useEffect(() => {
    if (!activeDoc || activeDoc.headings.length === 0) {
      setActiveHeadingId('');
      return;
    }

    const firstHeading = activeDoc.headings[0];
    setActiveHeadingId(firstHeading ? firstHeading.id : '');

    const elements = activeDoc.headings
      .map((h) => document.getElementById(h.id))
      .filter((el): el is HTMLElement => el !== null);

    if (elements.length === 0 || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        const topVisible = visible[0];
        if (topVisible?.target.id) {
          setActiveHeadingId(topVisible.target.id);
        }
      },
      {
        rootMargin: '-88px 0px -65% 0px',
        threshold: 0,
      },
    );

    for (const el of elements) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [activeDoc]);

  const openDoc = (event: React.MouseEvent<HTMLAnchorElement>, targetSlug: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    setDrawerOpen(false);
    navigateTo({ kind: 'docs', slug: targetSlug });
    window.scrollTo({ top: 0 });
  };

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const sidebarContent = (
    <nav aria-label="Documentation" className="space-y-6">
      {catalog.groups.map((group) => {
        const collapsed = Boolean(collapsedGroups[group.id]);
        return (
          <div key={group.id}>
            <button
              type="button"
              onClick={() => toggleGroup(group.id)}
              className="w-full flex items-center justify-between text-sm font-semibold text-[var(--ink-primary)] pb-2 hover:text-[var(--accent)] transition-[color] duration-150 cursor-pointer"
              aria-expanded={!collapsed}
            >
              <span>{group.title}</span>
              {collapsed ? (
                <ChevronRight className="w-4 h-4 text-[var(--ink-muted)]" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[var(--ink-muted)]" />
              )}
            </button>
            {!collapsed && (
              <ul className="space-y-0.5 border-l border-[var(--border-hairline)] pl-3">
                {group.items.map((item) => {
                  const isCurrent = activeDoc?.slug === item.slug;
                  return (
                    <li key={item.slug}>
                      <a
                        href={buildHref({ kind: 'docs', slug: item.slug })}
                        onClick={(e) => openDoc(e, item.slug)}
                        aria-current={isCurrent ? 'page' : undefined}
                        className={`block py-1.5 px-2.5 -ml-[13px] border-l-2 text-sm transition-[color,border-color,background-color] duration-150 rounded-r-md ${
                          isCurrent
                            ? 'border-[var(--accent)] text-[var(--accent)] font-medium bg-[var(--accent-soft)]'
                            : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {item.title}
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );

  if (!activeDoc) {
    return (
      <main className="pt-24 pb-20 px-6 max-w-3xl mx-auto">
        <p className="site-body">Documentation is currently empty.</p>
      </main>
    );
  }

  return (
    <div className="pt-16 min-h-screen bg-[var(--bg-canvas)]">
      {/* Mobile docs sub-bar */}
      <div className="lg:hidden sticky top-16 z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-header-scrolled)] backdrop-blur-md px-5 h-11 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--ink-primary)] cursor-pointer"
        >
          <Menu className="w-4 h-4" />
          <span>{copy.docs.menuButton}</span>
        </button>
        <span className="text-[0.8125rem] text-[var(--ink-muted)] truncate max-w-[55%]">
          {activeDoc.title}
        </span>
      </div>

      {/* Mobile sidebar drawer */}
      {drawerOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-xs"
          onClick={() => setDrawerOpen(false)}
        >
          <aside
            className="w-76 max-w-[85vw] h-full bg-[var(--bg-canvas)] border-r border-[var(--border-strong)] p-5 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-[var(--border-hairline)]">
              <span className="text-sm font-semibold text-[var(--ink-primary)]">
                {copy.docs.menuButton}
              </span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="w-8 h-8 inline-flex items-center justify-center rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                aria-label={copy.docs.closeDrawer}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="max-w-[1360px] mx-auto px-5 sm:px-8 flex items-start gap-10">
        {/* Fixed / Sticky Left Sidebar */}
        <aside className="hidden lg:block w-64 shrink-0 sticky top-16 h-[calc(100vh-4rem)] overflow-y-auto py-8 pr-4 border-r border-[var(--border-hairline)]">
          {sidebarContent}
        </aside>

        {/* Main Reading Column */}
        <main className="flex-1 min-w-0 py-8 sm:py-10 lg:px-4">
          <div className="max-w-[68ch] mx-auto">
            <div className="text-sm text-[var(--ink-muted)] mb-3">
              {activeDoc.groupTitle}
            </div>

            <MarkdownView
              markdown={activeDoc.markdown}
              locale={locale}
              theme={theme}
              knownSlugs={catalog.slugSet}
            />

            {/* Edit on GitHub + Prev / Next */}
            <div className="mt-14 pt-6 border-t border-[var(--border-hairline)] space-y-6">
              <div>
                <a
                  href={`${GITHUB_REPO_URL}/edit/main/${activeDoc.sourcePath}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 text-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
                >
                  <PencilLine className="w-4 h-4" />
                  <span>{copy.docs.editOnGithub}</span>
                </a>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {prevDoc ? (
                  <a
                    href={buildHref({ kind: 'docs', slug: prevDoc.slug })}
                    onClick={(e) => openDoc(e, prevDoc.slug)}
                    className="group rounded-xl border border-[var(--border-hairline)] hover:border-[var(--border-strong)] bg-[var(--bg-surface)]/50 p-4 transition-[border-color,background-color] duration-150"
                  >
                    <div className="flex items-center gap-1.5 text-[0.8125rem] text-[var(--ink-muted)] mb-1">
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>{copy.docs.previous}</span>
                    </div>
                    <div className="text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)] transition-[color] duration-150">
                      {prevDoc.title}
                    </div>
                  </a>
                ) : (
                  <div />
                )}

                {nextDoc && (
                  <a
                    href={buildHref({ kind: 'docs', slug: nextDoc.slug })}
                    onClick={(e) => openDoc(e, nextDoc.slug)}
                    className="group rounded-xl border border-[var(--border-hairline)] hover:border-[var(--border-strong)] bg-[var(--bg-surface)]/50 p-4 text-right transition-[border-color,background-color] duration-150"
                  >
                    <div className="flex items-center justify-end gap-1.5 text-[0.8125rem] text-[var(--ink-muted)] mb-1">
                      <span>{copy.docs.next}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </div>
                    <div className="text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)] transition-[color] duration-150">
                      {nextDoc.title}
                    </div>
                  </a>
                )}
              </div>
            </div>
          </div>
        </main>

        {/* Sticky Right On-This-Page TOC */}
        <aside className="hidden xl:block w-56 shrink-0 sticky top-16 max-h-[calc(100vh-4rem)] overflow-y-auto py-8 pl-4">
          {activeDoc.headings.length > 0 && (
            <div>
              <div className="text-sm font-semibold text-[var(--ink-primary)] mb-3">
                {copy.docs.onThisPage}
              </div>
              <ul className="space-y-1.5 border-l border-[var(--border-hairline)]">
                {activeDoc.headings.map((heading) => {
                  const isActive = activeHeadingId === heading.id;
                  return (
                    <li key={heading.id}>
                      <a
                        href={`#${heading.id}`}
                        onClick={(event) => {
                          const target = document.getElementById(heading.id);
                          if (target) {
                            event.preventDefault();
                            target.scrollIntoView({ behavior: 'smooth' });
                            setActiveHeadingId(heading.id);
                          }
                        }}
                        className={`block py-1 text-[0.8125rem] leading-snug -ml-px border-l-2 transition-[color,border-color] duration-150 ${
                          heading.level === 3 ? 'pl-5' : 'pl-3'
                        } ${
                          isActive
                            ? 'border-[var(--accent)] text-[var(--accent)] font-medium'
                            : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {heading.text}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
