import {
  ArrowRight,
  Check,
  Copy,
  Download,
  FileCode2,
  Folder,
  FolderOpen,
} from 'lucide-react';
import { useState } from 'react';
import type { Locale, Theme } from '../types';
import { ShowcaseStage } from '../components/ShowcaseStage';
import {
  assetUrl,
  buildHref,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  navigateTo,
} from '../lib/base';
import { getCopy } from '../lib/copy';
import { architectureAssetName } from '../lib/theme';

interface LandingPageProps {
  theme: Theme;
  locale: Locale;
}

type InstallTabId = 'desktop' | 'cli' | 'source';

const DESKTOP_MAC_CMD =
  'curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open';
const DESKTOP_WINDOWS_CMD =
  '& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1))) -Desktop -Open';

const CLI_INSTALL_CMD = `curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho serve

# In a second terminal inside your repository:
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --apply`;

const CLI_REMOTE_CMD = `muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply`;

const SOURCE_CMD = `git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web`;

function CopySnippet({
  code,
  copyLabel,
  copiedLabel,
}: {
  code: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-code)] overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-4 py-3.5">
        <pre className="m-0 overflow-x-auto font-mono text-[0.875rem] leading-[1.65] text-[var(--ink-primary)]">
          <code>{code}</code>
        </pre>
        <button
          type="button"
          onClick={handleCopy}
          className="shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[0.8125rem] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:border-[var(--border-strong)] transition-[color,border-color] duration-150 cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
    </div>
  );
}

export function LandingPage({ theme, locale }: LandingPageProps) {
  const copy = getCopy(locale);
  const [selectedFileIndex, setSelectedFileIndex] = useState(1);
  const [installTab, setInstallTab] = useState<InstallTabId>('desktop');

  const selectedTreeFile =
    copy.story.treeFiles[selectedFileIndex] ?? copy.story.treeFiles[0];

  const handleQuickstartClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    navigateTo({ kind: 'docs', slug: 'quickstart' });
    window.scrollTo({ top: 0 });
  };

  return (
    <main>
      {/* Hero section bleeding to y=0 behind borderless transparent navbar */}
      <section
        className="relative pt-28 sm:pt-34 pb-16 sm:pb-24 px-5 sm:px-8"
        style={{ backgroundImage: 'var(--hero-glow)' }}
      >
        <div className="max-w-[960px] mx-auto text-center">
          <h1 className="hero-display text-balance mx-auto max-w-[18ch] sm:max-w-[20ch]">
            {copy.hero.headline}
          </h1>

          <p className="mt-6 site-body text-balance max-w-[54ch] mx-auto">
            {copy.hero.subtitle}
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
            <a
              href={GITHUB_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl text-sm font-semibold bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
            >
              <Download className="w-4 h-4" />
              <span>{copy.hero.downloadCta}</span>
            </a>

            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 h-11 px-5 rounded-xl text-sm font-medium border border-[var(--border-strong)] bg-[var(--bg-surface)]/70 text-[var(--ink-primary)] hover:bg-[var(--bg-elevated)] transition-[background-color,border-color] duration-150"
            >
              <span>{copy.hero.githubCta}</span>
              <ArrowRight className="w-4 h-4 text-[var(--ink-muted)]" />
            </a>
          </div>

          <p className="mt-4 site-sm text-[var(--ink-muted)]">
            {copy.hero.platformNote}
          </p>
        </div>

        {/* Full-width interactive feature showcase stage */}
        <div className="mt-12 sm:mt-16">
          <ShowcaseStage theme={theme} locale={locale} />
        </div>
      </section>

      {/* The Context Story Section */}
      <section className="py-20 sm:py-28 px-5 sm:px-8 border-t border-[var(--border-hairline)]">
        <div className="max-w-[1200px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-14 items-start">
          <div className="lg:col-span-6 space-y-6">
            <h2 className="site-section-heading">{copy.story.heading}</h2>

            <div className="space-y-4 max-w-[62ch]">
              {copy.story.paragraphs.map((paragraph) => (
                <p key={paragraph} className="site-body">
                  {paragraph}
                </p>
              ))}
            </div>

            <ul className="space-y-3 pt-2 max-w-[62ch]">
              {copy.story.bullets.map((bullet) => (
                <li
                  key={bullet}
                  className="site-body pl-4 border-l-2 border-[var(--accent)]"
                >
                  {bullet}
                </li>
              ))}
            </ul>
          </div>

          {/* Interactive .muho/ Mission Control Tree */}
          <div className="lg:col-span-6 space-y-4">
            <p className="site-sm text-[var(--ink-muted)]">{copy.story.closing}</p>

            <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="divide-y divide-[var(--border-hairline)]">
                {copy.story.treeFiles.map((entry, idx) => {
                  const selected = idx === selectedFileIndex;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() => setSelectedFileIndex(idx)}
                      className={`w-full text-left px-4 py-3 flex items-center justify-between gap-3 transition-[background-color] duration-150 cursor-pointer ${
                        selected
                          ? 'bg-[var(--bg-elevated)]'
                          : 'hover:bg-[var(--bg-canvas)]/50'
                      }`}
                    >
                      <span
                        className="flex items-center gap-2.5 min-w-0 font-mono text-sm"
                        style={{ paddingLeft: `${entry.depth * 18}px` }}
                      >
                        {entry.isDir ? (
                          selected ? (
                            <FolderOpen className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          ) : (
                            <Folder className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                          )
                        ) : (
                          <FileCode2
                            className={`w-4 h-4 shrink-0 ${
                              selected ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                            }`}
                          />
                        )}
                        <span
                          className={`truncate ${
                            selected
                              ? 'text-[var(--ink-primary)] font-semibold'
                              : 'text-[var(--ink-secondary)]'
                          }`}
                        >
                          {entry.path}
                        </span>
                      </span>
                      <span className="hidden sm:inline text-[0.8125rem] text-[var(--ink-muted)] truncate max-w-[52%] text-right">
                        {entry.summary}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedTreeFile && (
                <div className="border-t border-[var(--border-strong)] bg-[var(--bg-code)] p-4 sm:p-5">
                  <div className="text-[0.8125rem] text-[var(--ink-muted)] mb-2.5">
                    {selectedTreeFile.summary}
                  </div>
                  <pre className="m-0 overflow-x-auto font-mono text-[0.8125rem] leading-[1.65] text-[var(--ink-primary)]">
                    <code>{selectedTreeFile.preview}</code>
                  </pre>
                </div>
              )}
            </div>

            <p className="site-sm text-[var(--ink-muted)]">{copy.story.treeCaption}</p>
          </div>
        </div>
      </section>

      {/* Six Core Capabilities: Typographic hairline grid */}
      <section className="py-20 sm:py-28 px-5 sm:px-8 border-t border-[var(--border-hairline)]">
        <div className="max-w-[1200px] mx-auto">
          <div className="max-w-[60ch] space-y-3 mb-14">
            <h2 className="site-section-heading">{copy.capabilities.heading}</h2>
            <p className="site-body">{copy.capabilities.subtitle}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 border-t border-[var(--border-hairline)]">
            {copy.capabilities.items.map((item) => (
              <article
                key={item.title}
                className="py-8 md:pr-8 lg:px-7 first:lg:pl-0 border-b border-[var(--border-hairline)] flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <h3 className="text-base font-semibold text-[var(--ink-primary)] tracking-[-0.015em]">
                    {item.title}
                  </h3>
                  <p className="site-body">{item.body}</p>
                </div>
                <p className="site-sm font-mono text-[var(--ink-muted)]">
                  {item.detail}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Architecture & Engineering Craft */}
      <section
        id="architecture"
        className="py-20 sm:py-28 px-5 sm:px-8 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/45 scroll-mt-16"
      >
        <div className="max-w-[1200px] mx-auto">
          <div className="max-w-[62ch] space-y-3 mb-12">
            <h2 className="site-section-heading">{copy.architecture.heading}</h2>
            <p className="site-body">{copy.architecture.subtitle}</p>
          </div>

          <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 sm:p-8 overflow-hidden">
            <img
              src={assetUrl(architectureAssetName(theme, locale))}
              alt={copy.architecture.diagramAlt}
              className="w-full h-auto block mx-auto"
            />
          </div>

          <div className="mt-12 grid grid-cols-1 md:grid-cols-2 gap-x-12 border-t border-[var(--border-hairline)]">
            {copy.architecture.pillars.map((pillar) => (
              <div
                key={pillar.title}
                className="py-7 border-b border-[var(--border-hairline)] space-y-2.5"
              >
                <h3 className="text-base font-semibold text-[var(--ink-primary)] tracking-[-0.015em]">
                  {pillar.title}
                </h3>
                <p className="site-body">{pillar.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Quick Install Section */}
      <section className="py-20 sm:py-28 px-5 sm:px-8 border-t border-[var(--border-hairline)]">
        <div className="max-w-[920px] mx-auto">
          <div className="space-y-3 mb-10">
            <h2 className="site-section-heading">{copy.install.heading}</h2>
            <p className="site-body max-w-[60ch]">{copy.install.subtitle}</p>
          </div>

          {/* Connected segmented switcher */}
          <div
            role="tablist"
            aria-label="Installation method"
            className="inline-flex max-w-full overflow-x-auto items-center p-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] mb-6"
          >
            {(
              [
                ['desktop', copy.install.tabs.desktop],
                ['cli', copy.install.tabs.cli],
                ['source', copy.install.tabs.source],
              ] as Array<[InstallTabId, string]>
            ).map(([id, label]) => {
              const active = installTab === id;
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => setInstallTab(id)}
                  className={`px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-[background-color,color] duration-150 cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-hairline)] shadow-xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] border border-transparent'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="space-y-5">
            {installTab === 'desktop' && (
              <>
                <p className="site-body max-w-[64ch]">{copy.install.desktopDesc}</p>
                <div>
                  <a
                    href={GITHUB_RELEASES_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 h-10 px-5 rounded-xl text-sm font-semibold bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color] duration-150"
                  >
                    <Download className="w-4 h-4" />
                    <span>{copy.install.desktopDownload}</span>
                  </a>
                </div>
                <p className="site-sm text-[var(--ink-muted)] pt-1">
                  {copy.install.desktopMacLabel}
                </p>
                <CopySnippet
                  code={DESKTOP_MAC_CMD}
                  copyLabel={copy.install.copy}
                  copiedLabel={copy.install.copied}
                />
                <p className="site-sm text-[var(--ink-muted)] pt-1">
                  {copy.install.desktopWindowsLabel}
                </p>
                <CopySnippet
                  code={DESKTOP_WINDOWS_CMD}
                  copyLabel={copy.install.copy}
                  copiedLabel={copy.install.copied}
                />
              </>
            )}

            {installTab === 'cli' && (
              <>
                <p className="site-body max-w-[64ch]">{copy.install.cliDesc}</p>
                <CopySnippet
                  code={CLI_INSTALL_CMD}
                  copyLabel={copy.install.copy}
                  copiedLabel={copy.install.copied}
                />
                <p className="site-sm text-[var(--ink-muted)] pt-1">
                  {copy.install.cliRemoteLabel}
                </p>
                <CopySnippet
                  code={CLI_REMOTE_CMD}
                  copyLabel={copy.install.copy}
                  copiedLabel={copy.install.copied}
                />
              </>
            )}

            {installTab === 'source' && (
              <>
                <p className="site-body max-w-[64ch]">{copy.install.sourceDesc}</p>
                <CopySnippet
                  code={SOURCE_CMD}
                  copyLabel={copy.install.copy}
                  copiedLabel={copy.install.copied}
                />
              </>
            )}

            <div className="pt-4 border-t border-[var(--border-hairline)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <p className="site-sm text-[var(--ink-muted)]">
                  {copy.install.supportedClisLabel}
                </p>
                <p className="site-sm text-[var(--ink-muted)]">
                  {copy.install.mobileNote}
                </p>
              </div>
              <a
                href={buildHref({ kind: 'docs', slug: 'quickstart' })}
                onClick={handleQuickstartClick}
                className="shrink-0 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] transition-[color] duration-150"
              >
                <span>{copy.install.readDocsCta}</span>
                <ArrowRight className="w-4 h-4" />
              </a>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
