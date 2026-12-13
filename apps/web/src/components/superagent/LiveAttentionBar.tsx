import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Send,
  Sparkles,
} from 'lucide-react';
import { GlobalLiveAttentionItem } from '../../types/muho';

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
  badgeClass: string;
  label: string;
} {
  if (item.kind === 'machine_offline') {
    return {
      dotClass: 'bg-rose-500',
      badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
      label: '机器离线',
    };
  }
  if (item.kind === 'blocked_dialog') {
    return {
      dotClass: 'bg-amber-500',
      badgeClass: 'border-amber-500/30 bg-amber-500/12 text-amber-800 dark:text-amber-300',
      label: '等待确认',
    };
  }
  if (item.kind === 'error') {
    return {
      dotClass: 'bg-rose-500',
      badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
      label: '异常告警',
    };
  }
  if (item.kind === 'drift') {
    return {
      dotClass: 'bg-amber-500',
      badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
      label: '状态漂移',
    };
  }
  return {
    dotClass: 'bg-sky-500',
    badgeClass: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
    label: '需人决策',
  };
}

function formatClock(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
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

  const openItems = items.filter((item) => item.status === 'open' && !item.autoResolved);
  if (openItems.length === 0) {
    return null;
  }

  const urgentCount = openItems.filter(
    (it) => it.kind === 'blocked_dialog' || it.kind === 'machine_offline' || it.kind === 'error',
  ).length;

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
    <div className="shrink-0 border-b border-hairline bg-rail/70">
      {/* Collapsible Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 flex-1 items-center gap-2 text-left text-[11.5px] font-medium text-primary hover:opacity-85 transition-opacity cursor-pointer"
        >
          <span
            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
              urgentCount > 0
                ? 'border-amber-500/35 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300'
            }`}
          >
            {urgentCount > 0 ? (
              <AlertTriangle className="h-3 w-3" />
            ) : (
              <Bell className="h-3 w-3" />
            )}
          </span>
          <span className="truncate font-semibold">实时待关注</span>
          <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-accent px-1.5 font-mono-code text-[10px] font-semibold">
            {openItems.length}
          </span>
          <span className="hidden sm:inline truncate text-[11px] text-muted">
            节点恢复工作后自动静默消解
          </span>
          {expanded ? (
            <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted" />
          )}
        </button>

        {expanded && openItems.length > 1 && onMarkAllRead && (
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => void runAction('mark-all', () => onMarkAllRead(openItems))}
            title="将当前所有待关注事项静默标为已读（不向节点发送消息）"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[10.5px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
          >
            <CheckCheck className="h-3 w-3" />
            <span>全部已读</span>
          </button>
        )}
      </div>

      {/* Expanded Live Cards */}
      {expanded && (
        <div
          className={`space-y-2 overflow-y-auto px-3 pb-2.5 ${
            compact ? 'max-h-[210px]' : 'max-h-[260px]'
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
            const timeLabel = formatClock(item.createdAt);

            return (
              <div
                key={`${item.missionId}:${item.id}`}
                className="rounded-xl border border-hairline bg-surface p-2.5 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                      {meta.label}
                    </span>
                    <span className="truncate rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10.5px] text-secondary">
                      {item.missionName}
                      {item.nodeId ? ` / ${nodeLabel}` : ''}
                    </span>
                    {timeLabel && (
                      <span className="font-mono-code text-[10px] text-muted">{timeLabel}</span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {onJumpToNode && (
                      <button
                        type="button"
                        onClick={() => onJumpToNode(item.missionId, item.nodeId)}
                        title="跳转到该节点终端直接处理"
                        className="inline-flex h-6 items-center gap-0.5 rounded-md border border-hairline bg-rail px-1.5 text-[10.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                      >
                        <span>跳转</span>
                        <ArrowUpRight className="h-3 w-3" />
                      </button>
                    )}
                    {onDelegateToSuperAgent && (
                      <button
                        type="button"
                        onClick={() => onDelegateToSuperAgent(item)}
                        title="填入 SuperAgent 输入框交由总控协同处理"
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-rail px-1.5 text-[10.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                      >
                        <Sparkles className="h-3 w-3 text-accent" />
                        {!compact && <span>交由总控</span>}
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
                      title="静默标为已读（不向节点投递消息）"
                      className="inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-[10.5px] text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <Check className="h-3 w-3" />
                      <span>已读</span>
                    </button>
                  </div>
                </div>

                {(item.title || item.summary) && (
                  <div className="mt-1.5 text-[12px] leading-snug text-primary">
                    {item.title && <span className="font-medium">{item.title}</span>}
                    {item.title && item.summary && item.summary !== item.title ? ' — ' : ''}
                    {item.summary && item.summary !== item.title && (
                      <span className="text-secondary">{item.summary}</span>
                    )}
                  </div>
                )}

                {item.question && item.question !== item.summary && (
                  <p className="mt-1 text-[11.5px] leading-relaxed text-secondary line-clamp-2">
                    {item.question}
                  </p>
                )}

                {/* Quick Actions + Custom Reply Toggle */}
                {(options.length > 0 || item.nodeId) && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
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
                        className={`inline-flex h-6 items-center rounded-md px-2 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                          idx === 0
                            ? 'bg-accent hover:opacity-90'
                            : 'border border-hairline bg-rail text-primary hover:bg-elevated'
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
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                      >
                        <MessageSquare className="h-3 w-3" />
                        <span>回复节点</span>
                      </button>
                    )}
                  </div>
                )}

                {isReplying && (
                  <div className="mt-2 flex items-center gap-1.5">
                    <input
                      type="text"
                      value={replyDrafts[item.id] ?? ''}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleCustomSubmit(item);
                        }
                      }}
                      placeholder={`直接答复 ${nodeLabel}…`}
                      className="h-7 min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-2.5 text-[12px] text-primary focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={busyKey !== null || !(replyDrafts[item.id] ?? '').trim()}
                      onClick={() => handleCustomSubmit(item)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer"
                    >
                      <Send className="h-3 w-3" />
                      <span>发送</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
