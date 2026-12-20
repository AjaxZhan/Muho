import React, { useRef, useState } from 'react';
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

function getAttentionKindMeta(item: GlobalLiveAttentionItem): {
  dotClass: string;
  label: string;
} {
  if (item.kind === 'machine_offline') {
    return { dotClass: 'bg-rose-500', label: '机器离线' };
  }
  if (item.kind === 'blocked_dialog') {
    return { dotClass: 'bg-orange-500', label: '等待确认' };
  }
  if (item.kind === 'error') {
    return { dotClass: 'bg-rose-500', label: '异常告警' };
  }
  if (item.kind === 'drift') {
    return { dotClass: 'bg-orange-500', label: '状态漂移' };
  }
  return { dotClass: 'bg-sky-500', label: '需要你确认' };
}

export const LiveAttentionBar: React.FC<LiveAttentionBarProps> = ({
  items,
  compact = false,
  onResolveItem,
  onMarkAllRead,
  onJumpToNode,
  onDelegateToSuperAgent,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [openReplyId, setOpenReplyId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  const openItems = items.filter((item) => item.status === 'open' && !item.autoResolved);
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

  return (
    <div className="shrink-0 bg-canvas">
      <div className={`mx-auto ${compact ? 'px-3 pt-2.5' : 'max-w-3xl px-4 sm:px-6 pt-3'}`}>
        {/* Subtle Collapsible Summary Header */}
        <div className="flex items-center justify-between gap-2 pb-1.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex min-w-0 items-center gap-2 text-left text-[12px] font-medium text-muted hover:text-primary transition-colors cursor-pointer"
          >
            <span className="truncate">实时待关注</span>
            <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-elevated px-1.5 font-mono-code text-[10.5px] font-semibold text-primary">
              {openItems.length}
            </span>
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            )}
          </button>

          {expanded && openItems.length > 1 && onMarkAllRead && (
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void runAction('mark-all', () => onMarkAllRead(openItems))}
              title="将当前所有待关注事项静默标为已读"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              <span>全部已读</span>
            </button>
          )}
        </div>

        {/* Clean "Needs your OK" Approval Cards */}
        {expanded && (
          <div
            className={`space-y-2.5 overflow-y-auto pb-1 ${
              compact ? 'max-h-[220px]' : 'max-h-[280px]'
            }`}
          >
            {openItems.map((item) => {
              const meta = getAttentionKindMeta(item);
              const nodeLabel = item.nodeName?.trim() || item.nodeId || 'mission';
              const options =
                item.options.length > 0
                  ? item.options
                  : item.kind === 'need_human'
                    ? ['已确认，请继续执行']
                    : [];
              const isReplying = openReplyId === item.id;
              const headline = item.title || item.summary || item.question || meta.label;
              const subtitleParts: string[] = [];
              if (item.summary && item.summary !== headline) subtitleParts.push(item.summary);
              if (item.question && item.question !== headline && item.question !== item.summary) {
                subtitleParts.push(item.question);
              }
              subtitleParts.push(
                item.nodeId ? `${item.missionName} · ${nodeLabel}` : item.missionName,
              );

              return (
                <div
                  key={`${item.missionId}:${item.id}`}
                  className="rounded-2xl border border-hairline bg-surface px-4 py-3.5 shadow-[0_1px_4px_rgba(0,0,0,0.03)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                      <span>{meta.label}</span>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {onJumpToNode && (
                        <button
                          type="button"
                          onClick={() => onJumpToNode(item.missionId, item.nodeId)}
                          title="跳转到该节点"
                          className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11.5px] text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                        >
                          <span>跳转</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction(`dismiss-${item.id}`, () =>
                            onResolveItem(item, '已阅（静默关闭）', false),
                          )
                        }
                        title="静默标为已读"
                        className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11.5px] text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <Check className="h-3 w-3" />
                        <span>已读</span>
                      </button>
                    </div>
                  </div>

                  <div className="mt-1 text-[14.5px] font-semibold leading-snug text-primary">
                    {headline}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[12.5px] leading-relaxed text-muted">
                    {subtitleParts.join(' · ')}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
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
                        className={`inline-flex h-8 items-center rounded-full px-3.5 text-[12.5px] font-medium transition-all disabled:opacity-50 cursor-pointer ${
                          idx === 0
                            ? 'bg-accent hover:opacity-90'
                            : 'border border-hairline bg-surface text-primary hover:bg-elevated'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                    {item.nodeId && (
                      <button
                        type="button"
                        onClick={() =>
                          setOpenReplyId((cur) => (cur === item.id ? null : item.id))
                        }
                        className="inline-flex h-8 items-center rounded-full border border-hairline bg-surface px-3.5 text-[12.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                      >
                        回复
                      </button>
                    )}
                    {onDelegateToSuperAgent && (
                      <button
                        type="button"
                        onClick={() => onDelegateToSuperAgent(item)}
                        className="inline-flex h-8 items-center rounded-full px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                      >
                        交给 Muho Bot
                      </button>
                    )}
                  </div>

                  {isReplying && (
                    <div className="mt-2.5 flex items-center gap-2">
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
                        placeholder={`直接答复 ${nodeLabel}…`}
                        className="h-8 min-w-0 flex-1 rounded-full border border-hairline bg-canvas px-3.5 text-[13px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyKey !== null || !(replyDrafts[item.id] ?? '').trim()}
                        onClick={() => handleCustomSubmit(item)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent hover:opacity-90 disabled:opacity-30 transition-opacity cursor-pointer"
                        title="发送回复"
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
