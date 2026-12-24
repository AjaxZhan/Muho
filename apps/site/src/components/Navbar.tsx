import { Menu, Moon, Search, Sun, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Locale, Route, Theme } from '../types';
import { assetUrl, buildHref, GITHUB_RELEASES_URL, GITHUB_REPO_URL, navigateTo } from '../lib/base';
import { getCopy } from '../lib/copy';

interface NavbarProps {
  route: Route;
  theme: Theme;
  locale: Locale;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onOpenSearch: () => void;
}

function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
      />
    </svg>
  );
}

export function Navbar({
  route,
  theme,
  locale,
  onToggleTheme,
  onToggleLocale,
  onOpenSearch,
}: NavbarProps) {
  const copy = getCopy(locale);
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const isHeroRoute = route.kind === 'home';
  const showSurface = !isHeroRoute || scrolled || mobileOpen;

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 18);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [route]);

  const handleNav = (event: React.MouseEvent<HTMLAnchorElement>, target: Route) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    setMobileOpen(false);
    navigateTo(target);
    if (target.hash) {
      window.setTimeout(() => {
        const el = document.getElementById(target.hash ?? '');
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 40);
    } else {
      window.scrollTo({ top: 0 });
    }
  };

  const navLinkClass = (active: boolean) =>
    `text-sm font-medium transition-[color] duration-150 ${
      active
        ? 'text-[var(--ink-primary)]'
        : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
    }`;

  return (
    <header
      className={`fixed top-0 inset-x-0 z-40 transition-[background-color,border-color,backdrop-filter] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        showSurface
          ? 'bg-[var(--bg-header-scrolled)] backdrop-blur-md border-b border-[var(--border-hairline)]'
          : 'bg-transparent border-b border-transparent'
      }`}
    >
      <div className="max-w-[1280px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-7 min-w-0">
          <a
            href={buildHref({ kind: 'home' })}
            onClick={(e) => handleNav(e, { kind: 'home' })}
            className="inline-flex items-center gap-2.5 shrink-0 focus:outline-none"
          >
            <img
              src={assetUrl('icon.svg')}
              alt=""
              width={28}
              height={28}
              className="w-7 h-7 rounded-[7px]"
            />
            <span className="text-[1.125rem] font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
              Muho
            </span>
          </a>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-6">
            <a
              href={buildHref({ kind: 'docs', slug: 'introduction' })}
              onClick={(e) => handleNav(e, { kind: 'docs', slug: 'introduction' })}
              className={navLinkClass(route.kind === 'docs')}
            >
              {copy.nav.docs}
            </a>
            <a
              href={buildHref({ kind: 'home', hash: 'architecture' })}
              onClick={(e) => handleNav(e, { kind: 'home', hash: 'architecture' })}
              className={navLinkClass(route.kind === 'home' && route.hash === 'architecture')}
            >
              {copy.nav.architecture}
            </a>
            <a
              href={buildHref({ kind: 'changelog' })}
              onClick={(e) => handleNav(e, { kind: 'changelog' })}
              className={navLinkClass(route.kind === 'changelog')}
            >
              {copy.nav.changelog}
            </a>
          </nav>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenSearch}
            className="inline-flex items-center gap-2 h-9 px-2.5 sm:px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]/75 hover:border-[var(--border-strong)] text-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[border-color,color,background-color] duration-150 cursor-pointer"
            aria-label={copy.nav.search}
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden lg:inline">{copy.nav.search}</span>
            <kbd className="hidden sm:inline-flex items-center text-[0.75rem] leading-none px-1.5 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-muted)]">
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onToggleLocale}
            className="h-9 px-2.5 rounded-lg text-sm font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)] transition-[color,background-color] duration-150 cursor-pointer"
            title={locale === 'en' ? '切换到简体中文' : 'Switch to English'}
          >
            {copy.nav.switchLang}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)] transition-[color,background-color] duration-150 cursor-pointer"
            aria-label={copy.nav.toggleTheme}
            title={copy.nav.toggleTheme}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="hidden sm:inline-flex w-9 h-9 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)] transition-[color,background-color] duration-150"
            aria-label="GitHub"
          >
            <GithubMark className="w-[18px] h-[18px]" />
          </a>

          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noreferrer"
            className="hidden sm:inline-flex items-center h-9 px-3.5 rounded-lg text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color] duration-150"
          >
            {copy.nav.download}
          </a>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="md:hidden w-9 h-9 inline-flex items-center justify-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)] transition-[color,background-color] duration-150 cursor-pointer"
            aria-label={mobileOpen ? copy.nav.closeMenu : copy.nav.openMenu}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-5 py-4 space-y-3">
          <nav aria-label="Mobile" className="flex flex-col gap-3">
            <a
              href={buildHref({ kind: 'docs', slug: 'introduction' })}
              onClick={(e) => handleNav(e, { kind: 'docs', slug: 'introduction' })}
              className="text-base font-medium text-[var(--ink-primary)]"
            >
              {copy.nav.docs}
            </a>
            <a
              href={buildHref({ kind: 'home', hash: 'architecture' })}
              onClick={(e) => handleNav(e, { kind: 'home', hash: 'architecture' })}
              className="text-base font-medium text-[var(--ink-primary)]"
            >
              {copy.nav.architecture}
            </a>
            <a
              href={buildHref({ kind: 'changelog' })}
              onClick={(e) => handleNav(e, { kind: 'changelog' })}
              className="text-base font-medium text-[var(--ink-primary)]"
            >
              {copy.nav.changelog}
            </a>
          </nav>
          <div className="pt-3 border-t border-[var(--border-hairline)] flex items-center gap-3">
            <a
              href={GITHUB_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              className="flex-1 inline-flex items-center justify-center h-10 px-4 rounded-lg text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)]"
            >
              {copy.nav.download}
            </a>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center h-10 px-4 rounded-lg text-sm font-medium border border-[var(--border-strong)] text-[var(--ink-primary)]"
            >
              GitHub
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
