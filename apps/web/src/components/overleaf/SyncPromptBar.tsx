import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpFromLine, CloudOff, FileDiff, Loader2 } from 'lucide-react';
import type { Locale } from '../../i18n';
import { syncTrForLocale } from './syncI18n';
import type { OverleafConnectionState } from './syncTypes';

export interface SyncPromptCardProps {
  changed: number;
  connection: OverleafConnectionState;
  locale: Locale;
  dismissing?: boolean;
  syncing?: boolean;
  onDismiss: () => void;
  onReview: () => void;
  onSync: () => void;
  onReconnect?: () => void;
}

export const SyncPromptCard: React.FC<SyncPromptCardProps> = ({
  changed,
  connection,
  locale,
  dismissing = false,
  syncing = false,
  onDismiss,
  onReview,
  onSync,
  onReconnect,
}) => {
  const ready = connection === 'ready';
  const busy = dismissing || syncing;
  const title =
    changed > 0
      ? syncTrForLocale(locale, 'prompt.title', changed)
      : syncTrForLocale(locale, 'prompt.titleSingle');
  const subtitle = ready
    ? syncTrForLocale(locale, 'prompt.subtitle')
    : syncTrForLocale(locale, `conn.${connection}`);

  const handlePrimary = () => {
    if (!ready && onReconnect) {
      onReconnect();
      return;
    }
    onSync();
  };

  return (
    <div
      role="region"
      aria-label={title}
      data-testid="paper-sync-prompt"
      className="pointer-events-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-600/25 bg-surface/95 px-3.5 py-2 text-[12.5px] shadow-lg backdrop-blur-md dark:border-emerald-400/25"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            ready ? 'bg-emerald-500' : connection === 'expired' ? 'bg-rose-500' : 'bg-amber-500'
          }`}
        />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-medium text-primary truncate">{title}</span>
          <span className="text-[12px] text-secondary truncate">{subtitle}</span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={onDismiss}
          className="cursor-pointer rounded-lg px-2.5 py-1 text-[12px] font-medium text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:cursor-default disabled:opacity-50"
        >
          {dismissing ? syncTrForLocale(locale, 'prompt.dismissing') : syncTrForLocale(locale, 'prompt.later')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onReview}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-hairline bg-canvas px-2.5 py-1 text-[12px] font-medium text-primary transition-colors hover:bg-elevated disabled:cursor-default disabled:opacity-50"
        >
          <FileDiff className="h-3.5 w-3.5 text-secondary" />
          <span>{syncTrForLocale(locale, 'prompt.review')}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={handlePrimary}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1 text-[12px] font-medium text-white transition-colors hover:bg-emerald-800 disabled:cursor-default disabled:opacity-50 dark:bg-emerald-600 dark:hover:bg-emerald-500"
        >
          {syncing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : ready ? (
            <ArrowUpFromLine className="h-3.5 w-3.5" />
          ) : (
            <CloudOff className="h-3.5 w-3.5" />
          )}
          <span>
            {syncing
              ? syncTrForLocale(locale, 'prompt.syncing')
              : ready
                ? syncTrForLocale(locale, 'prompt.sync')
                : connection === 'expired'
                  ? syncTrForLocale(locale, 'toolbar.relogin')
                  : syncTrForLocale(locale, 'toolbar.reconnect')}
          </span>
        </button>
      </div>
    </div>
  );
};

export interface SyncPromptBarProps extends SyncPromptCardProps {
  anchorElement: HTMLElement | null;
}

interface FloatingBox {
  left: number;
  width: number;
  bottom: number;
}

export const SyncPromptBar: React.FC<SyncPromptBarProps> = ({
  anchorElement,
  ...cardProps
}) => {
  const [mountMode, setMountMode] = useState<'workspace-child' | 'workspace-fixed' | 'viewport-fixed'>(
    'viewport-fixed',
  );
  const [workspaceEl, setWorkspaceEl] = useState<HTMLElement | null>(null);
  const [floatingBox, setFloatingBox] = useState<FloatingBox | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const found = anchorElement?.closest<HTMLElement>('[data-paper-workspace]') ?? null;
    if (!found) {
      setWorkspaceEl(null);
      setMountMode('viewport-fixed');
      setFloatingBox(null);
      return;
    }

    const pos = window.getComputedStyle(found).position;
    if (pos !== 'static') {
      setWorkspaceEl(found);
      setMountMode('workspace-child');
      setFloatingBox(null);
      return;
    }

    setWorkspaceEl(found);
    setMountMode('workspace-fixed');

    const updateRect = () => {
      const rect = found.getBoundingClientRect();
      const inset = 12;
      const width = Math.max(240, Math.min(rect.width - inset * 2, window.innerWidth - inset * 2));
      const left = Math.max(inset, Math.min(rect.left + inset, window.innerWidth - width - inset));
      const bottom = Math.max(inset, window.innerHeight - rect.bottom + inset);
      setFloatingBox({ left, width, bottom });
    };

    updateRect();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateRect);
      ro.observe(found);
    }
    window.addEventListener('resize', updateRect);
    window.addEventListener('scroll', updateRect, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect, true);
    };
  }, [anchorElement]);

  if (typeof document === 'undefined') {
    return null;
  }

  if (mountMode === 'workspace-child' && workspaceEl) {
    return createPortal(
      <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex justify-center">
        <SyncPromptCard {...cardProps} />
      </div>,
      workspaceEl,
    );
  }

  if (mountMode === 'workspace-fixed' && floatingBox) {
    return createPortal(
      <div
        className="pointer-events-none fixed z-30 flex justify-center"
        style={{
          left: `${floatingBox.left}px`,
          width: `${floatingBox.width}px`,
          bottom: `${floatingBox.bottom}px`,
        }}
      >
        <SyncPromptCard {...cardProps} />
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div className="pointer-events-none fixed inset-x-3 bottom-4 z-30 flex justify-end sm:right-4 sm:left-auto">
      <SyncPromptCard {...cardProps} />
    </div>,
    document.body,
  );
};
