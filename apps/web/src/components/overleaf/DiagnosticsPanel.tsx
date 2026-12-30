import React, { useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  TerminalSquare,
  X,
} from 'lucide-react';
import { usePaperLocale } from './i18n';
import type { PaperDiagnostic } from './types';

export interface DiagnosticsPanelProps {
  diagnostics: readonly PaperDiagnostic[];
  log?: string;
  compileError?: string | null;
  open: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
  onJumpToDiagnostic: (diag: PaperDiagnostic) => void;
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  diagnostics,
  log,
  compileError,
  open,
  onToggleOpen,
  onClose,
  onJumpToDiagnostic,
}) => {
  const { t } = usePaperLocale();
  const [view, setView] = useState<'issues' | 'log'>('issues');

  const count = diagnostics.length;
  if (count === 0 && !compileError && !open) return null;

  const summaryLabel =
    count === 1
      ? t('1 个问题')
      : count > 1
        ? t('{0} 个问题', count)
        : compileError
          ? t('编译诊断')
          : t('编译日志');

  return (
    <div className="shrink-0 border-t border-hairline bg-surface">
      <div className="flex h-8 items-center justify-between gap-2 px-3">
        <button
          type="button"
          onClick={onToggleOpen}
          className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-primary"
        >
          <AlertCircle
            className={`h-3.5 w-3.5 shrink-0 ${
              count > 0 || compileError ? 'text-rose-500' : 'text-muted'
            }`}
          />
          <span className="truncate">{summaryLabel}</span>
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-muted" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 text-muted" />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {open && log && (
            <div className="inline-flex rounded-md bg-elevated p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setView('issues')}
                className={`rounded px-1.5 py-0.5 transition-colors ${
                  view === 'issues' ? 'bg-canvas text-primary shadow-xs' : 'text-secondary'
                }`}
              >
                {t('问题列表')}
              </button>
              <button
                type="button"
                onClick={() => setView('log')}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
                  view === 'log' ? 'bg-canvas text-primary shadow-xs' : 'text-secondary'
                }`}
              >
                <TerminalSquare className="h-3 w-3" />
                <span>{t('编译日志')}</span>
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t('关闭提示')}
            title={t('关闭提示')}
            className="muho-paper-icon-btn h-6 w-6"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {open && (
        <div className="max-h-44 overflow-y-auto border-t border-hairline bg-canvas px-2 py-1.5">
          {view === 'log' && log ? (
            <pre className="whitespace-pre-wrap break-words px-1.5 py-1 font-mono-code text-[11px] leading-relaxed text-secondary">
              {log}
            </pre>
          ) : (
            <div className="space-y-1">
              {compileError && (
                <div className="rounded-md border border-rose-500/20 bg-rose-500/8 px-2.5 py-1.5 text-[12px] text-rose-600 dark:text-rose-400">
                  {compileError}
                </div>
              )}
              {diagnostics.map((diag, idx) => (
                <button
                  key={`${diag.file}:${diag.line}:${idx}`}
                  type="button"
                  onClick={() => onJumpToDiagnostic(diag)}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-elevated"
                >
                  <span className="mt-0.5 shrink-0 rounded bg-rose-500/12 px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-rose-600 dark:text-rose-400">
                    {diag.file}:{diag.line}
                  </span>
                  <span className="min-w-0 flex-1 break-words text-primary">
                    {diag.message}
                  </span>
                </button>
              ))}
              {diagnostics.length === 0 && !compileError && (
                <div className="px-2 py-2 text-[12px] text-muted">{t('无详细日志')}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
