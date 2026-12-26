import { tr } from '../i18n';
import React, { useEffect, useState } from 'react';
import {
  X,
  Inbox,
  CheckCircle2,
  Send,
  FileDiff,
  ArrowUpRight,
  BookOpen,
  Terminal,
  Copy,
  Check,
  CheckCheck,
  Trash2,
  MessageSquare,
  ChevronRight,
} from 'lucide-react';
import { InboxItem, InboxQuickAction, Mission } from '../types/muho';

interface PriorityInboxDrawerProps {
  mission: Mission;
  onClose: () => void;
  onResolveItem: (
    item: InboxItem,
    replyText: string,
    appendAgentsMd?: string,
    machineLoginTarget?: string
  ) => void;
  onDismissItem?: (item: InboxItem) => Promise<void> | void;
  onMarkAllRead?: () => Promise<void> | void;
  onDeleteItem?: (item: InboxItem) => Promise<void> | void;
  onClearInbox?: (scope: 'resolved' | 'all') => Promise<void> | void;
  onJumpToDiff: (nodeId: string) => void;
  onJumpToNode: (nodeId: string) => void;
}

const GENERIC_WATCHDOG_DETAIL =
  'Please inspect the terminal or provide guidance to unblock this node.';

function getKindMeta(item: InboxItem): { dotClass: string; label: string } {
  if (item.kind === 'machine_offline') {
    return { dotClass: 'bg-rose-500', label: tr('机器离线') };
  }
  if (item.kind === 'blocked_dialog') {
    return { dotClass: 'bg-amber-500', label: tr('等待确认') };
  }
  if (item.kind === 'drift') {
    return { dotClass: 'bg-amber-500', label: tr('状态漂移') };
  }
  if (item.kind === 'error') {
    if (/\bfinished\b/i.test(item.title)) {
      return { dotClass: 'bg-zinc-400', label: tr('已结束') };
    }
    return { dotClass: 'bg-rose-500', label: tr('异常告警') };
  }
  return item.severity === 'urgent'
    ? { dotClass: 'bg-amber-500', label: tr('需决策') }
    : { dotClass: 'bg-sky-500', label: tr('请示') };
}

export const PriorityInboxDrawer: React.FC<PriorityInboxDrawerProps> = ({
  mission,
  onClose,
  onResolveItem,
  onDismissItem,
  onMarkAllRead,
  onDeleteItem,
  onClearInbox,
  onJumpToDiff,
  onJumpToNode,
}) => {
  const [activeTab, setActiveTab] = useState<'pending' | 'resolved'>('pending');
  const [customReplies, setCustomReplies] = useState<Record<string, string>>({});
  const [openCustomId, setOpenCustomId] = useState<string | null>(null);
  const [copiedLoginCmd, setCopiedLoginCmd] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const pendingItems = mission.inboxItems.filter((i) => !i.resolved);
  const resolvedItems = mission.inboxItems.filter((i) => i.resolved);

  useEffect(() => {
    if (!confirmClearAll) return;
    const timer = window.setTimeout(() => setConfirmClearAll(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClearAll]);

  const handleAction = (item: InboxItem, action: InboxQuickAction) => {
    if (action.openDiffNodeId) {
      onJumpToDiff(action.openDiffNodeId);
      onClose();
      return;
    }
    onResolveItem(item, action.replyText, action.appendAgentsMd, action.machineLoginTarget);
  };

  const submitCustom = (item: InboxItem) => {
    const text = (customReplies[item.id] ?? '').trim();
    if (!text) return;
    onResolveItem(item, text);
    setCustomReplies((prev) => ({ ...prev, [item.id]: '' }));
    setOpenCustomId(null);
  };

  const runBusy = async (key: string, fn?: () => Promise<void> | void) => {
    if (!fn || busyAction) return;
    setBusyAction(key);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="muho-inbox fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
    >
      <div className="flex h-full w-full max-w-[520px] flex-col border-l border-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="muho-toolbar flex items-center justify-between border-b border-hairline px-5 py-3.5 bg-surface">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-rail text-primary">
              <Inbox className="h-3.5 w-3.5" />
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-[14.5px] font-semibold text-primary truncate">
                Priority Inbox
              </h2>
              {pendingItems.length > 0 && (
                <span className="toolbar-count inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 font-mono-code text-[10.5px] font-semibold">
                  {pendingItems.length}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title={tr('关闭')}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Filter & Batch Action Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-hairline bg-rail px-5 py-2">
          <div
            role="tablist"
            aria-label={tr('Inbox 筛选')}
            className="toolbar-tabs inline-flex items-center gap-1 rounded-lg border border-hairline bg-elevated p-0.5 text-[11.5px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pending'}
              onClick={() => {
                setActiveTab('pending');
                setConfirmClearAll(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-all cursor-pointer ${
                activeTab === 'pending'
                  ? 'border-hairline bg-surface text-primary shadow-2xs'
                  : 'border-transparent text-secondary hover:text-primary'
              }`}
            >
              <span>{tr('待处理')}</span>
              <span className="font-mono-code text-[10.5px] text-muted">
                {pendingItems.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'resolved'}
              onClick={() => {
                setActiveTab('resolved');
                setConfirmClearAll(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-all cursor-pointer ${
                activeTab === 'resolved'
                  ? 'border-hairline bg-surface text-primary shadow-2xs'
                  : 'border-transparent text-secondary hover:text-primary'
              }`}
            >
              <span>{tr('已处理')}</span>
              <span className="font-mono-code text-[10.5px] text-muted">
                {resolvedItems.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {activeTab === 'pending' && pendingItems.length > 0 && (
              <>
                {onMarkAllRead && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runBusy('read-all', onMarkAllRead)}
                    title={tr('将全部待处理事项静默标为已读（不向终端发送消息）')}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors disabled:opacity-45 cursor-pointer"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    <span>{tr('全部已读')}</span>
                  </button>
                )}
                {onClearInbox && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => {
                      if (!confirmClearAll) {
                        setConfirmClearAll(true);
                        return;
                      }
                      setConfirmClearAll(false);
                      void runBusy('clear-all', () => onClearInbox('all'));
                    }}
                    title={tr('清空当前 Mission 的全部 Inbox 消息')}
                    className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors disabled:opacity-45 cursor-pointer ${
                      confirmClearAll
                        ? 'border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-300'
                        : 'border-hairline bg-surface text-muted hover:border-rose-500/30 hover:text-rose-600 dark:hover:text-rose-400'
                    }`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{confirmClearAll ? tr('确认清空?') : tr('清空')}</span>
                  </button>
                )}
              </>
            )}

            {activeTab === 'resolved' && resolvedItems.length > 0 && onClearInbox && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runBusy('clear-resolved', () => onClearInbox('resolved'))}
                title={tr('删除全部已处理记录')}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-secondary hover:border-rose-500/30 hover:text-rose-600 dark:hover:text-rose-400 transition-colors disabled:opacity-45 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{tr('清空记录')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-canvas">
          {activeTab === 'pending' ? (
            pendingItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-hairline bg-rail px-6 py-12 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-hairline bg-surface text-emerald-600 dark:text-emerald-400 mb-3">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
                <div className="text-[13.5px] font-medium text-primary">{tr('暂无待处理事项')}</div>
                <p className="mt-1 text-[12px] text-muted">
                  {tr('节点需要人工确认或出现异常时会在此汇总')}
                </p>
                {resolvedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('resolved')}
                    className="mt-3 text-[12px] text-secondary hover:text-primary underline underline-offset-4 cursor-pointer"
                  >
                    {tr('查看')} {resolvedItems.length} {tr('条已处理记录')}
                  </button>
                )}
              </div>
            ) : (
              pendingItems.map((item) => {
                const isMachineOffline = item.kind === 'machine_offline';
                const kindMeta = getKindMeta(item);
                const hasNode = mission.nodes.some((n) => n.id === item.nodeId);
                const cleanedDetail =
                  item.detail &&
                  item.detail.trim() !== item.summary.trim() &&
                  item.detail.trim() !== GENERIC_WATCHDOG_DETAIL
                    ? item.detail.trim()
                    : '';
                const isSummaryRedundant =
                  !item.summary.trim() || item.summary.trim() === item.title.trim();
                const hasStackedOptions =
                  item.quickActions.length > 1 ||
                  item.quickActions.some((a) => a.label.length > 20);

                return (
                  <div
                    key={item.id}
                    className="group rounded-xl border border-hairline bg-surface p-3.5 transition-colors hover:border-strong space-y-2.5"
                  >
                    {/* Meta row */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${kindMeta.dotClass}`}
                        />
                        <span className="rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] font-medium text-primary">
                          {item.nodeId}
                        </span>
                        <span className="text-[11px] text-muted">{kindMeta.label}</span>
                        {item.escalatedFrom && (
                          <span className="rounded bg-rail border border-hairline px-1.5 py-0.5 font-mono-code text-[10px] text-secondary">
                            ↑ {item.escalatedFrom}
                          </span>
                        )}
                        <span className="font-mono-code text-[10.5px] text-muted">
                          · {item.timestamp}
                        </span>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        {hasNode && (
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToNode(item.nodeId);
                              onClose();
                            }}
                            title={tr('查看终端窗口')}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onDismissItem && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void runBusy(`dismiss-${item.id}`, () => onDismissItem(item))
                            }
                            title={tr('标为已读（不向终端发送消息）')}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors disabled:opacity-45 cursor-pointer"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onDeleteItem && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void runBusy(`delete-${item.id}`, () => onDeleteItem(item))
                            }
                            title={tr('删除该条消息')}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-colors disabled:opacity-45 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Content */}
                    <div className="space-y-1">
                      <h3 className="text-[13px] font-semibold text-primary leading-snug break-words">
                        {item.title}
                      </h3>
                      {!isSummaryRedundant && (
                        <p className="text-[12px] leading-relaxed text-secondary break-words">
                          {item.summary}
                        </p>
                      )}
                      {cleanedDetail && (
                        <div className="mt-1.5 border-l-2 border-strong pl-2.5 py-0.5 text-[12px] leading-relaxed text-secondary break-words">
                          {cleanedDetail}
                        </div>
                      )}
                    </div>

                    {/* Decision options (stacked full-width rows when multi-choice or long labels) */}
                    {hasStackedOptions && item.quickActions.length > 0 && (
                      <div className="space-y-1.5 pt-0.5">
                        {item.quickActions.map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => handleAction(item, act)}
                            className="group/opt flex w-full items-start justify-between gap-2.5 rounded-lg border border-hairline bg-rail px-3 py-2 text-left text-[12px] leading-relaxed text-primary hover:border-strong hover:bg-elevated transition-colors cursor-pointer"
                          >
                            <span className="flex items-start gap-2 min-w-0 flex-1 whitespace-normal break-words">
                              {act.openDiffNodeId ? (
                                <FileDiff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                              ) : act.machineLoginTarget ? (
                                <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                              ) : act.appendAgentsMd ? (
                                <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                              ) : null}
                              <span className="min-w-0 break-words">{act.label}</span>
                            </span>
                            <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted group-hover/opt:text-primary group-hover/opt:translate-x-0.5 transition-all" />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {!hasStackedOptions &&
                        item.quickActions.map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => handleAction(item, act)}
                            className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2.5 py-1 text-left text-[11.5px] leading-snug font-medium whitespace-normal break-words transition-colors cursor-pointer ${
                              act.primary
                                ? 'bg-accent hover:opacity-90'
                                : 'border border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                            }`}
                          >
                            {act.openDiffNodeId ? (
                              <FileDiff className="h-3 w-3 shrink-0" />
                            ) : act.machineLoginTarget ? (
                              <Terminal className="h-3 w-3 shrink-0" />
                            ) : act.appendAgentsMd ? (
                              <BookOpen className="h-3 w-3 shrink-0" />
                            ) : null}
                            <span>{act.label}</span>
                          </button>
                        ))}

                      {item.quickActions.length === 0 && hasNode && (
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToNode(item.nodeId);
                            onClose();
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                        >
                          <Terminal className="h-3 w-3 text-muted" />
                          {tr('查看终端')}
                        </button>
                      )}

                      {isMachineOffline &&
                        item.quickActions.some((a) => a.machineLoginTarget) &&
                        (() => {
                          const targetMachine = item.quickActions.find(
                            (a) => a.machineLoginTarget
                          )?.machineLoginTarget;
                          if (!targetMachine) return null;
                          const loginCmd = `hc machine login ${targetMachine}`;
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(loginCmd);
                                setCopiedLoginCmd(loginCmd);
                                window.setTimeout(() => setCopiedLoginCmd(null), 1500);
                              }}
                              className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md border border-hairline bg-rail px-2.5 py-1 font-mono-code text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                            >
                              {copiedLoginCmd === loginCmd ? (
                                <>
                                  <Check className="h-3 w-3 shrink-0 text-emerald-500" />
                                  <span>{tr('已复制')}</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3 shrink-0 text-muted" />
                                  <span className="truncate">{loginCmd}</span>
                                </>
                              )}
                            </button>
                          );
                        })()}

                      {!isMachineOffline && (
                        <button
                          type="button"
                          onClick={() =>
                            setOpenCustomId((prev) => (prev === item.id ? null : item.id))
                          }
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                            openCustomId === item.id
                              ? 'border-strong bg-elevated text-primary'
                              : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                          }`}
                        >
                          <MessageSquare className="h-3 w-3" />
                          <span>{tr('回复')}</span>
                        </button>
                      )}

                      {onDismissItem && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runBusy(`dismiss-btn-${item.id}`, () => onDismissItem(item))
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-muted hover:bg-elevated hover:text-primary transition-colors disabled:opacity-45 cursor-pointer"
                        >
                          <Check className="h-3 w-3" />
                          <span>{tr('已读')}</span>
                        </button>
                      )}
                    </div>

                    {/* Custom reply box */}
                    {openCustomId === item.id && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          submitCustom(item);
                        }}
                        className="flex gap-1.5 pt-2 border-t border-hairline"
                      >
                        <input
                          autoFocus
                          value={customReplies[item.id] ?? ''}
                          onChange={(e) =>
                            setCustomReplies((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              submitCustom(item);
                            }
                          }}
                          placeholder={tr('回注指令给 {0}（Cmd+Enter 发送）…', item.nodeId)}
                          className="h-8 flex-1 rounded-lg border border-hairline bg-canvas px-2.5 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!(customReplies[item.id] ?? '').trim()}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-accent px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
                        >
                          <Send className="h-3 w-3" />
                          {tr('发送')}
                        </button>
                      </form>
                    )}
                  </div>
                );
              })
            )
          ) : resolvedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-hairline bg-rail px-6 py-12 text-center">
              <div className="text-[13px] font-medium text-secondary">{tr('暂无已处理记录')}</div>
              <p className="mt-1 text-[12px] text-muted">
                {tr('已回复或已读忽略的事项会保留在这里，可随时清空')}
              </p>
            </div>
          ) : (
            resolvedItems.map((item) => (
              <div
                key={item.id}
                className="group rounded-xl border border-hairline bg-surface px-3.5 py-2.5 space-y-1 transition-colors hover:border-strong"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-secondary">
                      {item.nodeId}
                    </span>
                    <span className="font-mono-code text-[10.5px] text-muted">
                      {item.timestamp}
                    </span>
                  </div>
                  {onDeleteItem && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void runBusy(`del-res-${item.id}`, () => onDeleteItem(item))}
                      title={tr('删除该条记录')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted opacity-70 group-hover:opacity-100 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="text-[12.5px] font-medium text-primary break-words">
                  {item.title}
                </div>
                {item.resolvedNote && (
                  <div className="text-[11.5px] text-muted break-words">
                    {item.resolvedNote === '已读' || item.resolvedNote === '已一键标为已读'
                      ? tr('已读')
                      : tr('回复：{0}', item.resolvedNote)}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
