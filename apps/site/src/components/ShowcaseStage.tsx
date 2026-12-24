import {
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Globe,
  Laptop,
  MessageSquare,
  RotateCcw,
  Send,
  Server,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import type { Locale, Theme } from '../types';
import { assetUrl } from '../lib/base';
import { getCopy } from '../lib/copy';
import { workbenchAssetName } from '../lib/theme';

type ShowcaseTabId = 'tree' | 'messaging' | 'bot' | 'glossary' | 'tunnel';

interface ShowcaseStageProps {
  theme: Theme;
  locale: Locale;
}

export function ShowcaseStage({ theme, locale }: ShowcaseStageProps) {
  const copy = getCopy(locale);
  const [activeTab, setActiveTab] = useState<ShowcaseTabId>('tree');

  // Messaging interactive state
  const [turnFinished, setTurnFinished] = useState(false);
  const [addedExtraMsg, setAddedExtraMsg] = useState(false);

  // Bot interactive state
  const [traceExpanded, setTraceExpanded] = useState(false);
  const [attentionResolved, setAttentionResolved] = useState(false);

  // Glossary interactive state
  const [capturedTerms, setCapturedTerms] = useState<string[]>(['PagedAttention']);
  const [glossaryExplained, setGlossaryExplained] = useState(false);

  // Tunnel interactive state
  const [forwardActive, setForwardActive] = useState(true);

  const tabs: Array<{ id: ShowcaseTabId; label: string; Icon: typeof GitBranch }> = [
    { id: 'tree', label: copy.showcase.tabs.tree, Icon: GitBranch },
    { id: 'messaging', label: copy.showcase.tabs.messaging, Icon: MessageSquare },
    { id: 'bot', label: copy.showcase.tabs.bot, Icon: Bot },
    { id: 'glossary', label: copy.showcase.tabs.glossary, Icon: BookOpen },
    { id: 'tunnel', label: copy.showcase.tabs.tunnel, Icon: Globe },
  ];

  const activeMessages = addedExtraMsg
    ? [...copy.showcase.messaging.queuedMessages, copy.showcase.messaging.extraMessage]
    : copy.showcase.messaging.queuedMessages;

  const toggleTermCapture = (term: string) => {
    setGlossaryExplained(false);
    setCapturedTerms((prev) =>
      prev.includes(term) ? prev.filter((item) => item !== term) : [...prev, term],
    );
  };

  const windowTitle: Record<ShowcaseTabId, string> = {
    tree: 'Muho Workbench · my-acl-rebuttal (local, gpu1, dev-box)',
    messaging: 'Muho Delivery Engine · State-Aware Inbox Queue',
    bot: 'Muho Bot · Cross-Mission Orchestration & Live Attention',
    glossary: 'Muho Terminal Glossary · Live Context Capture',
    tunnel: 'Muho Desktop · LoopbackProxy & Remote Port Forward',
  };

  return (
    <div className="w-full max-w-[1160px] mx-auto">
      {/* Connected segmented feature tab bar */}
      <div className="flex justify-center mb-5">
        <div
          role="tablist"
          aria-label="Muho feature previews"
          className="inline-flex max-w-full overflow-x-auto items-center p-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
        >
          {tabs.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-canvas)] text-[var(--ink-primary)] shadow-xs border border-[var(--border-hairline)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] border border-transparent'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[var(--accent)]' : ''}`} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* macOS-style Showcase Window Frame */}
      <div
        className="rounded-2xl overflow-hidden bg-[var(--bg-surface)] border border-[var(--border-strong)]"
        style={{ boxShadow: 'var(--window-shadow)' }}
      >
        {/* Window Chrome */}
        <div className="h-10 px-4 flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70">
          <div className="flex items-center gap-2 shrink-0" aria-hidden="true">
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--ink-muted)]/35" />
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--ink-muted)]/35" />
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--ink-muted)]/35" />
          </div>
          <div className="text-[0.8125rem] font-mono text-[var(--ink-muted)] truncate px-4">
            {windowTitle[activeTab]}
          </div>
          <div className="w-12 shrink-0" />
        </div>

        {/* Tab 1: Real full-res Workbench screenshot */}
        {activeTab === 'tree' && (
          <div className="bg-[var(--bg-canvas)]">
            <img
              src={assetUrl(workbenchAssetName(theme, locale))}
              alt={copy.showcase.workbenchAlt}
              className="w-full h-auto block"
            />
            <div className="px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] text-center site-sm text-[var(--ink-muted)]">
              {copy.showcase.workbenchCaption}
            </div>
          </div>
        )}

        {/* Tab 2: Interactive State-Aware Messaging */}
        {activeTab === 'messaging' && (
          <div className="p-5 sm:p-7 bg-[var(--bg-canvas)] min-h-[430px] flex flex-col justify-between gap-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left: Live Agent Terminal */}
              <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-code)] overflow-hidden flex flex-col">
                <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Terminal className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                    <span className="text-sm font-mono font-medium text-[var(--ink-primary)] truncate">
                      {copy.showcase.messaging.nodeTitle}
                    </span>
                  </div>
                  <span
                    className={`text-[0.8125rem] font-medium shrink-0 ${
                      turnFinished
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {turnFinished ? copy.showcase.messaging.idleLabel : copy.showcase.messaging.busyLabel}
                  </span>
                </div>

                <div className="p-4 font-mono text-[0.8125rem] leading-6 space-y-3 flex-1">
                  <div className="text-[var(--ink-primary)]">{copy.showcase.messaging.runningCommand}</div>
                  {!turnFinished ? (
                    <div className="space-y-1.5 text-[var(--ink-muted)]">
                      <div>collecting ... collected 14 items</div>
                      <div>tests/test_kv_cache.py::test_prefetch_hit PASSED</div>
                      <div>tests/test_kv_cache.py::test_eviction_order RUNNING...</div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="text-emerald-600 dark:text-emerald-400">
                        {copy.showcase.messaging.completedCommand}
                      </div>
                      <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3 text-[var(--ink-primary)] space-y-1.5">
                        <div className="text-[var(--accent)] font-semibold">
                          {`<muho_inbox count="${activeMessages.length}" coalesced="true">`}
                        </div>
                        {activeMessages.map((msg) => (
                          <div key={`${msg.from}-${msg.time}`} className="text-[var(--ink-secondary)]">
                            <span className="text-[var(--ink-primary)]">{msg.from}</span>: {msg.text}
                          </div>
                        ))}
                        <div className="text-[var(--accent)] font-semibold">{'</muho_inbox>'}</div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Right: Delivery Queue */}
              <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-hairline)]">
                    <span className="text-sm font-semibold text-[var(--ink-primary)]">
                      {turnFinished
                        ? copy.showcase.messaging.coalescedHeading.replace('2', String(activeMessages.length))
                        : copy.showcase.messaging.queueHeading}
                    </span>
                    <span className="text-sm font-mono tabular-nums text-[var(--ink-muted)]">
                      {turnFinished ? '0' : String(activeMessages.length)}
                    </span>
                  </div>

                  {turnFinished ? (
                    <div className="py-8 text-center space-y-2">
                      <CheckCircle2 className="w-6 h-6 text-emerald-500 mx-auto" />
                      <p className="site-sm text-[var(--ink-secondary)]">
                        {copy.showcase.messaging.emptyQueue}
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--border-hairline)] mt-1">
                      {activeMessages.map((msg) => (
                        <li key={`${msg.from}-${msg.time}`} className="py-3 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[0.8125rem] font-mono">
                            <span className="text-[var(--accent)] font-medium">{msg.from}</span>
                            <span className="text-[var(--ink-muted)] tabular-nums">{msg.time}</span>
                          </div>
                          <p className="text-[0.875rem] text-[var(--ink-secondary)] leading-snug">{msg.text}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="pt-3 border-t border-[var(--border-hairline)] flex flex-wrap items-center gap-2">
                  {!turnFinished ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setTurnFinished(true)}
                        className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color] duration-150 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{copy.showcase.messaging.flushButton}</span>
                      </button>
                      {!addedExtraMsg && (
                        <button
                          type="button"
                          onClick={() => setAddedExtraMsg(true)}
                          className="inline-flex items-center h-9 px-3 rounded-lg text-sm font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-elevated)] transition-[background-color] duration-150 cursor-pointer"
                        >
                          {copy.showcase.messaging.addMsgButton}
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTurnFinished(false);
                        setAddedExtraMsg(false);
                      }}
                      className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg text-sm font-medium border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--bg-elevated)] transition-[background-color] duration-150 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{copy.showcase.messaging.resetButton}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            <p className="site-sm text-[var(--ink-muted)]">{copy.showcase.messaging.hint}</p>
          </div>
        )}

        {/* Tab 3: Interactive Muho Bot & Live Attention */}
        {activeTab === 'bot' && (
          <div className="p-5 sm:p-7 bg-[var(--bg-canvas)] min-h-[430px] grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left: Muho Bot Thread */}
            <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5 flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div className="pb-3 border-b border-[var(--border-hairline)] flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                  <Bot className="w-4 h-4 text-[var(--accent)]" />
                  <span>{copy.showcase.bot.channelTitle}</span>
                </div>

                <div className="ml-auto max-w-[90%] rounded-xl bg-[var(--bg-elevated)] px-4 py-3 text-sm text-[var(--ink-primary)]">
                  {copy.showcase.bot.userPrompt}
                </div>

                <div className="space-y-3">
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3 text-sm text-[var(--ink-secondary)]">
                    {copy.showcase.bot.botReply}
                  </div>

                  {/* Collapsible [SILENT_ACK] trace */}
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-code)] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setTraceExpanded((prev) => !prev)}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between text-[0.8125rem] font-mono text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-[color] duration-150 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        {traceExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                        <span>{copy.showcase.bot.traceToggle}</span>
                      </span>
                    </button>
                    {traceExpanded && (
                      <div className="px-3.5 pb-3 pt-1 border-t border-[var(--border-hairline)] font-mono text-[0.8125rem] text-[var(--ink-muted)] space-y-1.5">
                        {copy.showcase.bot.traceLines.map((line) => (
                          <div key={line}>{line}</div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Auto-resolving Live Attention */}
            <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5 flex flex-col justify-between gap-5">
              <div className="space-y-4">
                <div className="pb-3 border-b border-[var(--border-hairline)] flex items-center justify-between">
                  <span className="text-sm font-semibold text-[var(--ink-primary)]">
                    {copy.showcase.bot.attentionTitle}
                  </span>
                  <span className="text-sm font-mono tabular-nums text-[var(--ink-muted)]">
                    {attentionResolved ? '0' : '1'}
                  </span>
                </div>

                <div
                  className={`rounded-xl border p-4 space-y-2 transition-[border-color,background-color] duration-200 ${
                    attentionResolved
                      ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
                      : 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                  }`}
                >
                  <div
                    className={`text-sm font-semibold ${
                      attentionResolved ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--accent)]'
                    }`}
                  >
                    {attentionResolved
                      ? copy.showcase.bot.attentionResolvedTitle
                      : copy.showcase.bot.attentionActiveTitle}
                  </div>
                  <p className="site-sm text-[var(--ink-secondary)]">
                    {attentionResolved
                      ? copy.showcase.bot.attentionResolvedBody
                      : copy.showcase.bot.attentionActiveBody}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setAttentionResolved((prev) => !prev)}
                className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color] duration-150 cursor-pointer"
              >
                {attentionResolved ? copy.showcase.bot.retriggerButton : copy.showcase.bot.resolveButton}
              </button>
            </div>
          </div>
        )}

        {/* Tab 4: Interactive Terminal Glossary */}
        {activeTab === 'glossary' && (
          <div className="p-5 sm:p-7 bg-[var(--bg-canvas)] min-h-[430px] grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left: Terminal output with clickable terms */}
            <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-code)] overflow-hidden flex flex-col">
              <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[var(--ink-muted)]" />
                <span className="text-sm font-mono font-medium text-[var(--ink-primary)]">
                  {copy.showcase.glossary.terminalTitle}
                </span>
              </div>
              <div className="p-4 font-mono text-[0.8125rem] leading-7 space-y-3 flex-1">
                {copy.showcase.glossary.terms.map((item) => {
                  const selected = capturedTerms.includes(item.term);
                  const parts = item.sourceLine.split(item.term);
                  return (
                    <div key={item.term} className="text-[var(--ink-secondary)]">
                      <span>{parts[0] ?? ''}</span>
                      <button
                        type="button"
                        onClick={() => toggleTermCapture(item.term)}
                        className={`px-1.5 py-0.5 rounded font-semibold transition-[background-color,color,border-color] duration-150 cursor-pointer border ${
                          selected
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]'
                            : 'bg-[var(--bg-elevated)] text-[var(--ink-primary)] border-[var(--border-strong)] hover:border-[var(--accent-border)]'
                        }`}
                      >
                        {item.term}
                      </button>
                      <span>{parts[1] ?? ''}</span>
                    </div>
                  );
                })}
              </div>
              <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] site-sm text-[var(--ink-muted)]">
                {copy.showcase.glossary.captureHint}
              </div>
            </div>

            {/* Right: Glossary Basket */}
            <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="pb-3 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2">
                  <span className="text-sm font-mono font-semibold text-[var(--ink-primary)] truncate">
                    {copy.showcase.glossary.basketTitle}
                  </span>
                  <span className="text-sm font-mono tabular-nums text-[var(--ink-muted)]">
                    {capturedTerms.length}
                  </span>
                </div>

                {capturedTerms.length === 0 ? (
                  <p className="py-6 site-sm text-[var(--ink-muted)]">{copy.showcase.glossary.captureHint}</p>
                ) : (
                  <ul className="divide-y divide-[var(--border-hairline)]">
                    {copy.showcase.glossary.terms
                      .filter((item) => capturedTerms.includes(item.term))
                      .map((item) => (
                        <li key={item.term} className="py-2.5 space-y-1">
                          <div className="text-sm font-mono font-semibold text-[var(--ink-primary)]">
                            {item.term}
                          </div>
                          {glossaryExplained ? (
                            <>
                              <p className="text-[0.875rem] text-[var(--ink-secondary)] leading-snug">
                                {item.explanation}
                              </p>
                              <p className="text-[0.8125rem] text-[var(--accent)] leading-snug">
                                {item.missionTieIn}
                              </p>
                            </>
                          ) : (
                            <p className="text-[0.8125rem] font-mono text-[var(--ink-muted)] truncate">
                              {item.sourceLine}
                            </p>
                          )}
                        </li>
                      ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2.5">
                {glossaryExplained && (
                  <p className="text-[0.8125rem] text-emerald-600 dark:text-emerald-400">
                    {copy.showcase.glossary.explainedBanner}
                  </p>
                )}
                <button
                  type="button"
                  disabled={capturedTerms.length === 0}
                  onClick={() => setGlossaryExplained(true)}
                  className="w-full inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] disabled:opacity-45 transition-[background-color,opacity] duration-150 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{copy.showcase.glossary.explainButton}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 5: Interactive Remote Server & Port Forward */}
        {activeTab === 'tunnel' && (
          <div className="p-5 sm:p-7 bg-[var(--bg-canvas)] min-h-[430px] flex flex-col justify-between gap-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between gap-3">
                <Laptop className="w-5 h-5 text-[var(--ink-primary)]" />
                <div>
                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                    {copy.showcase.tunnel.clientLabel}
                  </div>
                  <div className="mt-1 font-mono text-[0.8125rem] text-[var(--accent)]">
                    {forwardActive ? copy.showcase.tunnel.localUrl : '127.0.0.1:49210 (LoopbackProxy)'}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between gap-3">
                <Server className="w-5 h-5 text-[var(--accent)]" />
                <div>
                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                    {copy.showcase.tunnel.serverLabel}
                  </div>
                  <div className="mt-1 font-mono text-[0.8125rem] text-[var(--ink-muted)]">
                    127.0.0.1:3721 (SSH -L)
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between gap-3">
                <Terminal className="w-5 h-5 text-[var(--ink-primary)]" />
                <div>
                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                    {copy.showcase.tunnel.gpuLabel}
                  </div>
                  <div className="mt-1 font-mono text-[0.8125rem] text-[var(--ink-muted)]">
                    {copy.showcase.tunnel.remoteTarget}
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-code)] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                    {copy.showcase.tunnel.forwardTitle}
                  </div>
                  <div
                    className={`text-[0.8125rem] mt-0.5 ${
                      forwardActive
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    {forwardActive ? copy.showcase.tunnel.activeLabel : copy.showcase.tunnel.stoppedLabel}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setForwardActive((prev) => !prev)}
                  className="inline-flex items-center gap-2 h-9 px-4 rounded-lg text-sm font-medium bg-[var(--cta-primary-bg)] text-[var(--cta-primary-fg)] hover:bg-[var(--cta-primary-hover)] transition-[background-color] duration-150 cursor-pointer"
                >
                  <span>
                    {forwardActive
                      ? copy.showcase.tunnel.toggleButtonOn
                      : copy.showcase.tunnel.toggleButtonOff}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="pt-3 border-t border-[var(--border-hairline)] font-mono text-[0.8125rem] space-y-1.5 text-[var(--ink-secondary)] overflow-x-auto">
                <div>$ {copy.showcase.tunnel.sshLine}</div>
                <div className={forwardActive ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)] line-through'}>
                  {copy.showcase.tunnel.portLine}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
