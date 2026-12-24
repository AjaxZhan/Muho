import { tr } from '../../i18n';
import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Send,
} from 'lucide-react';
import { GlobalLiveAttentionItem } from '../../types/muho';
import { isImeComposingKeyEvent } from '../../utils/ime';

export interface LiveAttentionBarProps {
  items: GlobalLiveAttentionItem[];
  compact?: boolean;
  onResolveItem: (
    item: GlobalLiveAttentionItem,
    replyText: string,
    deliver: boolean,
  ) => Promise<void> | void;
  onMarkAllRead?: (items: GlobalLiveAttentionItem[]) => Promise<void> | void;
  onJumpToNode?: (missionId: string, nodeId: string | null) => void;
  onDelegateToSuperAgent?: (item: GlobalLiveAttentionItem) => void;
}

function isAuthBlockedItem(item: GlobalLiveAttentionItem): boolean {
  if (item.kind !== 'blocked_dialog') return false;
  const text = `${item.title}\n${item.summary}`;
  return /\bblocked\s*\(auth\)|sign\s*in\s*required/i.test(text);
}

function getAttentionKindMeta(item: GlobalLiveAttentionItem): {
  dotClass: string;
  label: string;
  isAuthBlock: boolean;
} {
  if (item.kind === 'machine_offline') {
    return { dotClass: 'bg-rose-500', label: tr('机器离线'), isAuthBlock: false };
  }
  if (item.kind === 'blocked_dialog') {
    const isAuthBlock = isAuthBlockedItem(item);
    return {
      dotClass: 'bg-orange-500',
      label: isAuthBlock ? tr('需要登录') : tr('等待确认'),
      isAuthBlock,
    };
  }
  if (item.kind === 'error') {
    return { dotClass: 'bg-rose-500', label: tr('异常告警'), isAuthBlock: false };
  }
  if (item.kind === 'drift') {
    return { dotClass: 'bg-orange-500', label: tr('状态漂移'), isAuthBlock: false };
  }
  return { dotClass: 'bg-sky-500', label: tr('需要你确认'), isAuthBlock: false };
}

function formatRelativeAge(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return tr('刚刚');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return tr('{0}分钟前', diffMin);
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return tr('{0}小时前', diffHour);
  const diffDay = Math.floor(diffHour / 24);
  return tr('{0}天前', diffDay);
}

function summarizeKinds(items: GlobalLiveAttentionItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = getAttentionKindMeta(item).label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, count]) => `${count} ${label}`)
    .join(' · ');
}

export const LiveAttentionBar: React.FC<LiveAttentionBarProps> = ({
  items,
  compact = false,
  onResolveItem,
  onMarkAllRead,
  onJumpToNode,
  onDelegateToSuperAgent,
}) => {
  // Default expanded only when there is an explicit `need_human` decision;
  // collapse passive status alerts (`blocked_dialog` / `error` / `drift`) into a calm 1-line bar.
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [openReplyId, setOpenReplyId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  const openItems = useMemo(
    () => items.filter((item) => item.status === 'open' && !item.autoResolved),
    [items],
  );
  const hasNeedHuman = openItems.some((item) => item.kind === 'need_human');
  const alerts = openItems.filter((item) => item.kind !== 'need_human');
  const expanded = userExpanded ?? hasNeedHuman;

  if (openItems.length === 0) {
    return null;
  }

  const runAction = async (key: string, fn: () => Promise<void> | void) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCustomSubmit = (item: GlobalLiveAttentionItem) => {
    const draft = (replyDrafts[item.id] ?? '').trim();
    if (!draft) return;
    void runAction(`reply-${item.id}`, async () => {
      await onResolveItem(item, draft, true);
      setReplyDrafts((prev) => ({ ...prev, [item.id]: '' }));
      setOpenReplyId((cur) => (cur === item.id ? null : cur));
    });
  };

  const summaryText = summarizeKinds(openItems);
  const dotColor = hasNeedHuman
    ? 'bg-sky-500'
    : openItems.some((it) => it.kind === 'machine_offline' || it.kind === 'error')
      ? 'bg-rose-500'
      : 'bg-orange-500';

  return (
    <div className="shrink-0 border-b border-hairline bg-rail/60">
      <div className={compact ? 'px-3 py-2' : 'mx-auto max-w-3xl px-4 sm:px-6 py-2'}>
        {/* Calm 1-Line Collapsible Summary Header */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setUserExpanded(!expanded)}
            className="inline-flex min-w-0 items-center gap-1.5 text-left text-[12px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
            <span className="shrink-0">{tr('实时待关注')}</span>
            <span className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-elevated px-1.5 font-mono-code text-[10.5px] font-semibold text-primary">
              {openItems.length}
            </span>
            {!expanded && summaryText && (
              <span className="truncate text-[11.5px] font-normal text-muted">
                · {summaryText}
              </span>
            )}
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-muted" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
            )}
          </button>

          {alerts.length > 1 && onMarkAllRead && (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runAction('mark-all', () => onMarkAllRead(alerts))}
              title={tr('将当前告警标为已读，保留待答复的问题')}
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              <span>{tr('全部已读')}</span>
            </button>
          )}
        </div>

        {/* Compact Attention Rows */}
        {expanded && (
          <div
            className={`mt-2 space-y-1.5 overflow-y-auto pr-0.5 ${
              compact ? 'max-h-[220px]' : 'max-h-[260px]'
            }`}
          >
            {openItems.map((item) => {
              const meta = getAttentionKindMeta(item);
              const nodeLabel = item.nodeName?.trim() || item.nodeId || 'mission';
              const locationLabel = item.nodeId
                ? `${item.missionName} · ${nodeLabel}`
                : item.missionName;
              const ageLabel = formatRelativeAge(item.createdAt);
              const options = item.kind === 'need_human' ? item.options : [];
              const isReplying = openReplyId === item.id;
              const headline = item.title || item.summary || item.question || meta.label;
              const detailText =
                item.summary && item.summary !== headline
                  ? item.summary
                  : item.question && item.question !== headline
                    ? item.question
                    : '';
              const showReplyBtn = Boolean(item.nodeId) && item.kind === 'need_human';
              const showJumpPrimary = item.kind === 'blocked_dialog' && Boolean(onJumpToNode && item.nodeId);

              return (
                <div
                  key={`${item.missionId}:${item.id}`}
                  className="rounded-xl border border-hairline bg-surface px-3 py-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted">
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`} />
                        <span className="font-medium text-secondary">{meta.label}</span>
                        <span>·</span>
                        <span className="truncate">{locationLabel}</span>
                        {ageLabel && (
                          <>
                            <span>·</span>
                            <span className="shrink-0">{ageLabel}</span>
                          </>
                        )}
                      </div>

                      <div className="mt-0.5 text-[13px] font-semibold leading-snug text-primary">
                        {headline}
                      </div>

                      {detailText && (
                        <div className="mt-0.5 truncate text-[12px] leading-snug text-muted">
                          {detailText}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      {onJumpToNode && !showJumpPrimary && (
                        <button
                          type="button"
                          onClick={() => onJumpToNode(item.missionId, item.nodeId)}
                          title={tr('跳转到该节点')}
                          className="inline-flex h-6 items-center gap-0.5 rounded-full px-2 text-[11px] text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                        >
                          <span>{tr('跳转')}</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(`dismiss-${item.id}`, () =>
                            onResolveItem(item, tr('已阅（静默关闭）'), false),
                          )
                        }
                        title={item.kind === 'need_human' ? tr('关闭已在其他地方处理的问题') : tr('静默标为已读')}
                        className="inline-flex h-6 items-center gap-0.5 rounded-full px-2 text-[11px] text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <Check className="h-3 w-3" />
                        <span>{item.kind === 'need_human' ? tr('已处理') : tr('已读')}</span>
                      </button>
                    </div>
                  </div>

                  {(options.length > 0 || showJumpPrimary || showReplyBtn || onDelegateToSuperAgent) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {showJumpPrimary && onJumpToNode && (
                        <button
                          type="button"
                          onClick={() => onJumpToNode(item.missionId, item.nodeId)}
                          className="inline-flex h-7 items-center gap-1 rounded-full bg-accent px-3 text-[11.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                        >
                          <span>{meta.isAuthBlock ? tr('跳转终端登录') : tr('去终端处理')}</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      )}
                      {options.map((opt, idx) => (
                        <button
                          key={`${item.id}-opt-${idx}`}
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void runAction(`opt-${item.id}-${idx}`, () =>
                              onResolveItem(item, opt, true),
                            )
                          }
                          className={`inline-flex h-7 items-center rounded-full px-3 text-[11.5px] font-medium transition-all disabled:opacity-50 cursor-pointer ${
                            idx === 0 && !showJumpPrimary
                              ? 'bg-accent hover:opacity-90'
                              : 'border border-hairline bg-surface text-primary hover:bg-elevated'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                      {showReplyBtn && (
                        <button
                          type="button"
                          onClick={() =>
                            setOpenReplyId((cur) => (cur === item.id ? null : item.id))
                          }
                          className="inline-flex h-7 items-center rounded-full border border-hairline bg-surface px-3 text-[11.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                        >
                          {tr('回复')}
                        </button>
                      )}
                      {onDelegateToSuperAgent && (
                        <button
                          type="button"
                          onClick={() => onDelegateToSuperAgent(item)}
                          className="inline-flex h-7 items-center rounded-full px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                        >
                          {tr('交给 Muho Bot')}
                        </button>
                      )}
                    </div>
                  )}

                  {isReplying && showReplyBtn && (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="text"
                        value={replyDrafts[item.id] ?? ''}
                        onCompositionStart={() => {
                          isComposingRef.current = true;
                        }}
                        onCompositionEnd={() => {
                          isComposingRef.current = false;
                          lastCompositionEndAtRef.current = Date.now();
                        }}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !isImeComposingKeyEvent(e, {
                              isComposing: isComposingRef.current,
                              lastCompositionEndAt: lastCompositionEndAtRef.current,
                            })
                          ) {
                            e.preventDefault();
                            handleCustomSubmit(item);
                          }
                        }}
                        placeholder={tr('直接答复 {0}…', nodeLabel)}
                        className="h-7.5 min-w-0 flex-1 rounded-full border border-hairline bg-canvas px-3 text-[12.5px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyKey !== null || !(replyDrafts[item.id] ?? '').trim()}
                        onClick={() => handleCustomSubmit(item)}
                        className="inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-full bg-accent hover:opacity-90 disabled:opacity-30 transition-opacity cursor-pointer"
                        title={tr('发送回复')}
                      >
                        <Send className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
