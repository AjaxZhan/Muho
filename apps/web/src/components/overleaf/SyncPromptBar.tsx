import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloudOff, FileDiff } from 'lucide-react';
import type { Locale } from '../../i18n';
import { syncTrForLocale } from './syncI18n';
import type { OverleafConnectionState } from './syncTypes';

export interface SyncPromptCardProps {
  changed: number;
  connection: OverleafConnectionState;
  locale: Locale;
  dismissing?: boolean;
  workspaceDirty?: boolean;
  variant?: 'docked' | 'floating';
  onDismiss: () => void;
  onReview: () => void;
  onReconnect?: () => void;
}

export const SyncPromptCard: React.FC<SyncPromptCardProps> = ({
  changed,
  connection,
  locale,
  dismissing = false,
  workspaceDirty = false,
  variant = 'docked',
  onDismiss,
  onReview,
  onReconnect,
}) => {
  const ready = connection === 'ready';
  const needsReconnect = (connection === 'expired' || connection === 'offline') && Boolean(onReconnect);

  const title =
    changed > 0
      ? syncTrForLocale(locale, 'prompt.title', changed)
      : syncTrForLocale(locale, 'prompt.titleSingle');
  const subtitle = !ready
    ? syncTrForLocale(locale, `conn.${connection}`)
    : workspaceDirty
      ? syncTrForLocale(locale, 'prompt.dirtyHint')
      : syncTrForLocale(locale, 'prompt.subtitle');

  const handlePrimary = () => {
    if (needsReconnect && onReconnect) {
      onReconnect();
      return;
    }
    onReview();
  };

  const primaryLabel = needsReconnect
    ? connection === 'expired'
      ? syncTrForLocale(locale, 'toolbar.relogin')
      : syncTrForLocale(locale, 'toolbar.reconnect')
    : syncTrForLocale(locale, 'prompt.reviewAndSync');

  const containerClass =
    variant === 'docked'
      ? 'flex w-full flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 text-[12px]'
      : 'pointer-events-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-600/25 bg-surface/95 px-3 py-2 text-[12px] shadow-lg backdrop-blur-md dark:border-emerald-400/25';

  return (
    <div
      role="region"
      aria-label={title}
      data-testid="paper-sync-prompt"
      className={containerClass}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            ready
              ? workspaceDirty
                ? 'bg-amber-500'
                : 'bg-emerald-500'
              : connection === 'expired'
                ? 'bg-rose-500'
                : 'bg-amber-500'
          }`}
        />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="truncate font-medium text-primary">{title}</span>
          <span
            className={`truncate text-[11.5px] ${
              ready && workspaceDirty ? 'text-amber-700 dark:text-amber-300' : 'text-secondary'
            }`}
          >
            {subtitle}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          disabled={dismissing}
          onClick={onDismiss}
          className="cursor-pointer rounded-md px-2 py-1 text-[11.5px] font-medium text-secondary transition-colors hover:bg-elevated hover:text-primary disabled:cursor-default disabled:opacity-50"
        >
          {dismissing
            ? syncTrForLocale(locale, 'prompt.dismissing')
            : syncTrForLocale(locale, 'prompt.later')}
        </button>
        <button
          type="button"
          disabled={dismissing}
          onClick={handlePrimary}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-emerald-800 disabled:cursor-default disabled:opacity-50 dark:bg-emerald-600 dark:hover:bg-emerald-500"
        >
          {needsReconnect ? (
            <CloudOff className="h-3.5 w-3.5" />
          ) : (
            <FileDiff className="h-3.5 w-3.5" />
          )}
          <span>{primaryLabel}</span>
        </button>
      </div>
    </div>
  );
};

export interface SyncPromptBarProps extends Omit<SyncPromptCardProps, 'variant'> {
  anchorElement: HTMLElement | null;
}

interface FloatingBox {
  left: number;
  width: number;
  bottom: number;
}

type MountMode = 'pending' | 'workspace-flow' | 'workspace-fixed' | 'viewport-fixed';

export const SyncPromptBar: React.FC<SyncPromptBarProps> = ({
  anchorElement,
  ...cardProps
}) => {
  const [mountMode, setMountMode] = useState<MountMode>('pending');
  const [workspaceEl, setWorkspaceEl] = useState<HTMLElement | null>(null);
  const [floatingBox, setFloatingBox] = useState<FloatingBox | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const found =
      anchorElement?.closest<HTMLElement>('[data-testid="muho-paper-workspace"]') ??
      anchorElement?.closest<HTMLElement>('[data-paper-workspace]') ??
      null;

    if (!found) {
      setWorkspaceEl(null);
      setMountMode('viewport-fixed');
      setFloatingBox(null);
      return;
    }

    const style = window.getComputedStyle(found);
    if (style.display.includes('flex') && style.flexDirection === 'column') {
      // Reserve an in-flow footer strip inside the flex-column workspace so neither
      // the editor status bar nor the terminal bottom is ever occluded on any screen width.
      setWorkspaceEl(found);
      setMountMode('workspace-flow');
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

  if (typeof document === 'undefined' || mountMode === 'pending') {
    return null;
  }

  if (mountMode === 'workspace-flow' && workspaceEl) {
    return createPortal(
      <div
        data-testid="paper-sync-prompt-row"
        className="shrink-0 border-t border-hairline bg-surface px-2.5 py-1.5 sm:px-3.5"
      >
        <SyncPromptCard {...cardProps} variant="docked" />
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
        <SyncPromptCard {...cardProps} variant="floating" />
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div className="pointer-events-none fixed inset-x-3 bottom-4 z-30 flex justify-end sm:right-4 sm:left-auto">
      <SyncPromptCard {...cardProps} variant="floating" />
    </div>,
    document.body,
  );
};
