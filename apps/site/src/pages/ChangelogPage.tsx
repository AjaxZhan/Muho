import { ArrowUpRight } from 'lucide-react';
import { useMemo } from 'react';
import type { Locale, Theme } from '../types';
import { MarkdownView } from '../components/MarkdownView';
import { GITHUB_RELEASES_URL } from '../lib/base';
import { getCopy } from '../lib/copy';
import { getChangelogContent, getDocsCatalog } from '../lib/docsLoader';

interface ChangelogPageProps {
  theme: Theme;
  locale: Locale;
}

export function ChangelogPage({ theme, locale }: ChangelogPageProps) {
  const copy = getCopy(locale);
  const catalog = useMemo(() => getDocsCatalog(locale), [locale]);
  const changelog = useMemo(() => getChangelogContent(locale), [locale]);

  return (
    <div className="pt-16 min-h-screen bg-[var(--bg-canvas)]">
      <div className="max-w-[1120px] mx-auto px-5 sm:px-8 py-10 sm:py-14 flex items-start gap-12">
        <main className="flex-1 min-w-0">
          <div className="max-w-[68ch]">
            <div className="pb-6 mb-8 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-4">
              <p className="site-body m-0">{copy.changelog.subtitle}</p>
              <a
                href={GITHUB_RELEASES_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] transition-[color] duration-150"
              >
                <span>{copy.changelog.releasesLink}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>

            <MarkdownView
              markdown={changelog.markdown}
              locale={locale}
              theme={theme}
              knownSlugs={catalog.slugSet}
            />
          </div>
        </main>

        {changelog.headings.length > 0 && (
          <aside className="hidden lg:block w-56 shrink-0 sticky top-24 max-h-[calc(100vh-7rem)] overflow-y-auto pl-4">
            <div className="text-sm font-semibold text-[var(--ink-primary)] mb-3">
              {copy.docs.onThisPage}
            </div>
            <ul className="space-y-1.5 border-l border-[var(--border-hairline)]">
              {changelog.headings
                .filter((h) => h.level === 2)
                .map((heading) => (
                  <li key={heading.id}>
                    <a
                      href={`#${heading.id}`}
                      onClick={(event) => {
                        const target = document.getElementById(heading.id);
                        if (target) {
                          event.preventDefault();
                          target.scrollIntoView({ behavior: 'smooth' });
                        }
                      }}
                      className="block py-1 pl-3 text-[0.8125rem] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
                    >
                      {heading.text}
                    </a>
                  </li>
                ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  );
}
