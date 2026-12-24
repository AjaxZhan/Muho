import type { Locale, Route } from '../types';
import {
  assetUrl,
  buildHref,
  GITHUB_CONTRIBUTING_URL,
  GITHUB_LICENSE_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  GITHUB_SECURITY_URL,
  navigateTo,
} from '../lib/base';
import { getCopy } from '../lib/copy';

interface FooterProps {
  locale: Locale;
}

export function Footer({ locale }: FooterProps) {
  const copy = getCopy(locale);

  const handleInternal = (event: React.MouseEvent<HTMLAnchorElement>, target: Route) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    navigateTo(target);
    window.scrollTo({ top: 0 });
  };

  return (
    <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
      <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-12 flex flex-col md:flex-row md:items-center justify-between gap-8">
        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            <img src={assetUrl('icon.svg')} alt="" width={24} height={24} className="w-6 h-6 rounded-[6px]" />
            <span className="text-base font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">Muho</span>
            <span className="text-[var(--ink-muted)] site-sm">·</span>
            <a
              href={GITHUB_LICENSE_URL}
              target="_blank"
              rel="noreferrer"
              className="site-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
            >
              {copy.footer.license}
            </a>
          </div>
          <p className="site-sm text-[var(--ink-muted)] max-w-md">{copy.footer.tagline}</p>
        </div>

        <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-6 gap-y-2 site-sm">
          <a
            href={buildHref({ kind: 'docs', slug: 'introduction' })}
            onClick={(e) => handleInternal(e, { kind: 'docs', slug: 'introduction' })}
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
          >
            {copy.footer.docs}
          </a>
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
          >
            {copy.footer.github}
          </a>
          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
          >
            {copy.footer.releases}
          </a>
          <a
            href={GITHUB_CONTRIBUTING_URL}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
          >
            {copy.footer.contributing}
          </a>
          <a
            href={GITHUB_SECURITY_URL}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150"
          >
            {copy.footer.security}
          </a>
        </nav>
      </div>
    </footer>
  );
}
