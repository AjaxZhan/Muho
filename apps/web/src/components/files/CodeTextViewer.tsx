import React, { useEffect, useMemo, useRef } from 'react';
import { highlightLinesToSafeHtml } from './highlightEngine';

interface CodeTextViewerProps {
  content: string;
  language?: string;
  softWrap: boolean;
  highlightLine?: number | null;
  highlightNonce?: number;
}

export const CodeTextViewer: React.FC<CodeTextViewerProps> = ({
  content,
  language,
  softWrap,
  highlightLine = null,
  highlightNonce = 0,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const highlightedLines = useMemo(
    () => highlightLinesToSafeHtml(content, language),
    [content, language],
  );

  useEffect(() => {
    if (!highlightLine || highlightLine <= 0) return;
    const container = containerRef.current;
    if (!container) return;
    const row = container.querySelector<HTMLElement>(`[data-line-number="${highlightLine}"]`);
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightLine, highlightNonce, content]);

  const gutterWidthClass =
    highlightedLines.length >= 10000
      ? 'w-14'
      : highlightedLines.length >= 1000
        ? 'w-12'
        : 'w-10';

  return (
    <div
      ref={containerRef}
      className="muho-hljs h-full w-full overflow-auto bg-canvas font-mono-code text-[12.5px] leading-[1.6]"
    >
      <div className="min-w-full py-3">
        {highlightedLines.map((lineHtml, idx) => {
          const lineNum = idx + 1;
          const isTarget = highlightLine === lineNum;
          return (
            <div
              key={lineNum}
              data-line-number={lineNum}
              className={`flex items-start px-3 transition-colors ${
                isTarget
                  ? 'bg-amber-500/15 ring-1 ring-inset ring-amber-500/30'
                  : 'hover:bg-elevated/45'
              }`}
            >
              <span
                className={`${gutterWidthClass} shrink-0 select-none pr-3 text-right text-[11.5px] ${
                  isTarget ? 'font-semibold text-amber-600 dark:text-amber-300' : 'text-muted/70'
                }`}
              >
                {lineNum}
              </span>
              <span
                className={`flex-1 min-w-0 ${
                  softWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                }`}
                // Input is guaranteed escaped & tokenized exclusively by highlight.js core
                dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};
