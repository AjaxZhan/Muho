import { useEffect, useState } from 'react';
import type { Locale, Route, Theme } from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Footer } from './components/Footer';
import { Navbar } from './components/Navbar';
import { SearchModal } from './components/SearchModal';
import { parseRouteFromLocation } from './lib/base';
import { getDocsCatalog } from './lib/docsLoader';
import { applyLocale, applyTheme, getInitialLocale, getInitialTheme } from './lib/theme';
import { ChangelogPage } from './pages/ChangelogPage';
import { DocsPage } from './pages/DocsPage';
import { LandingPage } from './pages/LandingPage';

export function App() {
  const [route, setRoute] = useState<Route>(() =>
    parseRouteFromLocation(window.location),
  );
  const [theme, setTheme] = useState<Theme>(() => getInitialTheme());
  const [locale, setLocale] = useState<Locale>(() => getInitialLocale());
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    applyLocale(locale);
  }, [locale]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRouteFromLocation(window.location));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (route.kind === 'home') {
      document.title =
        locale === 'zh-CN'
          ? 'Muho: 把散落在多台机器上的编程 Agent 连成一个团队'
          : 'Muho: Turn scattered coding agents across machines into one team';
    } else if (route.kind === 'changelog') {
      document.title = locale === 'zh-CN' ? '更新日志 · Muho' : 'Changelog · Muho';
    } else {
      const catalog = getDocsCatalog(locale);
      const doc = catalog.bySlug.get(route.slug) ?? catalog.pages[0];
      document.title = doc ? `${doc.title} · Muho Docs` : 'Muho Docs';
    }
  }, [route, locale]);

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
        <Navbar
          route={route}
          theme={theme}
          locale={locale}
          onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          onToggleLocale={() => setLocale((prev) => (prev === 'en' ? 'zh-CN' : 'en'))}
          onOpenSearch={() => setSearchOpen(true)}
        />

        <div className="flex-1">
          {route.kind === 'home' && <LandingPage theme={theme} locale={locale} />}
          {route.kind === 'docs' && (
            <DocsPage slug={route.slug} hash={route.hash} theme={theme} locale={locale} />
          )}
          {route.kind === 'changelog' && <ChangelogPage theme={theme} locale={locale} />}
        </div>

        <Footer locale={locale} />

        <SearchModal
          open={searchOpen}
          locale={locale}
          onClose={() => setSearchOpen(false)}
        />
      </div>
    </ErrorBoundary>
  );
}

export default App;
