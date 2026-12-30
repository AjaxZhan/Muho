import React, { useMemo } from 'react';
import { computeLineDiff } from './lineDiff';
import { syncTrForLocale } from './syncI18n';
import type { Locale } from '../../i18n';

export interface DiffPatchViewProps {
  before: string;
  after: string;
  locale: Locale;
  label?: string;
  maxHeightClass?: string;
}

export const DiffPatchView: React.FC<DiffPatchViewProps> = ({
  before,
  after,
  locale,
  label,
  maxHeightClass = 'max-h-[34vh]',
}) => {
  const diff = useMemo(() => computeLineDiff(before, after), [before, after]);

  return (
    <div className="overflow-hidden rounded-lg border border-hairline bg-canvas">
      {label && (
        <div className="flex items-center justify-between gap-2 border-b border-hairline bg-elevated/45 px-3 py-1.5 text-[11.5px]">
          <span className="font-medium text-secondary truncate">{label}</span>
          {!diff.identical && (
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono-code text-[11px] tabular-nums">
              {diff.added > 0 && (
                <span className="text-emerald-700 dark:text-emerald-300">+{diff.added}</span>
              )}
              {diff.removed > 0 && (
                <span className="text-rose-700 dark:text-rose-300">-{diff.removed}</span>
              )}
            </span>
          )}
        </div>
      )}

      {diff.identical ? (
        <div className="px-3 py-3 text-[12px] text-muted">
          {syncTrForLocale(locale, 'diff.identical')}
        </div>
      ) : (
        <div className={`overflow-auto font-mono-code text-[12px] leading-[1.6] ${maxHeightClass}`}>
          {diff.rows.map((row, idx) => {
            if (row.type === 'ellipsis') {
              return (
                <div
                  key={`ellipsis-${idx}`}
                  className="select-none border-y border-hairline/60 bg-elevated/35 px-3 py-0.5 text-[11px] text-muted"
                >
                  ···
                </div>
              );
            }

            const rowCls =
              row.type === 'add'
                ? 'bg-emerald-500/12 text-emerald-900 dark:text-emerald-200'
                : row.type === 'del'
                  ? 'bg-rose-500/12 text-rose-900 dark:text-rose-200'
                  : 'text-secondary';

            const symbol = row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' ';
            const symbolCls =
              row.type === 'add'
                ? 'text-emerald-600 dark:text-emerald-400'
                : row.type === 'del'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-muted/45';

            return (
              <div key={`${row.type}-${idx}`} className={`flex items-stretch px-2.5 py-px ${rowCls}`}>
                <span className="w-7 shrink-0 select-none pr-1.5 text-right text-[10.5px] tabular-nums text-muted/70">
                  {row.oldLine ?? ''}
                </span>
                <span className="w-7 shrink-0 select-none pr-1.5 text-right text-[10.5px] tabular-nums text-muted/70">
                  {row.newLine ?? ''}
                </span>
                <span className={`w-4 shrink-0 select-none font-semibold ${symbolCls}`}>
                  {symbol}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                  {row.text.length > 0 ? row.text : ' '}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
