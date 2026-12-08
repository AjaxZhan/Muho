import React, { useState } from 'react';
import {
  X,
  Inbox,
  AlertTriangle,
  CheckCircle2,
  Send,
  FileDiff,
  ExternalLink,
  BookOpen,
  WifiOff,
  Terminal,
  Copy,
  Check,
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
  onJumpToDiff: (nodeId: string) => void;
  onJumpToNode: (nodeId: string) => void;
}

export const PriorityInboxDrawer: React.FC<PriorityInboxDrawerProps> = ({
  mission,
  onClose,
  onResolveItem,
  onJumpToDiff,
  onJumpToNode,
}) => {
  const [customReplies, setCustomReplies] = useState<Record<string, string>>({});
  const [openCustomId, setOpenCustomId] = useState<string | null>(null);
  const [copiedLoginCmd, setCopiedLoginCmd] = useState<string | null>(null);

  const pendingItems = mission.inboxItems.filter((i) => !i.resolved);
  const resolvedItems = mission.inboxItems.filter((i) => i.resolved);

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

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Inbox className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[14.5px] font-semibold text-primary">
                  Priority Inbox
                </h2>
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono-code text-[10.5px] font-semibold text-amber-800 dark:text-amber-300">
                  {pendingItems.length} 待处理
                </span>
              </div>
              <p className="text-[11.5px] text-secondary mt-0.5">
                聚合 <code className="font-mono-code">muho ask-human</code> 决策与{' '}
                <code className="font-mono-code">hc-core</code> 机器健康告警
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-canvas">
          {pendingItems.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-6 text-center space-y-2">
              <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 mx-auto" />
              <div className="text-[13.5px] font-semibold text-primary">
                当前所有 need_human 决策事项均已处理完毕
              </div>
              <p className="text-[12px] text-secondary">
                各节点正在按确认策略自主推进，无需人工轮询窗口。
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                待您决策 ({pendingItems.length})
              </div>

              {pendingItems.map((item) => {
                const isMachineOffline = item.kind === 'machine_offline';
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border bg-surface p-4 shadow-sm space-y-3 ${
                      isMachineOffline ? 'border-rose-500/40' : 'border-amber-500/35'
                    }`}
                  >
                    {/* Top row */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-code text-[10.5px] font-semibold ${
                            isMachineOffline
                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {isMachineOffline ? (
                            <WifiOff className="h-3 w-3" />
                          ) : (
                            <AlertTriangle className="h-3 w-3" />
                          )}
                          {item.nodeId}
                        </span>
                        {item.escalatedFrom && (
                          <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-secondary">
                            升级自 {item.escalatedFrom}
                          </span>
                        )}
                        <span className="font-mono-code text-[10.5px] text-muted">
                          {item.timestamp}
                        </span>
                      </div>

                      {mission.nodes.some((n) => n.id === item.nodeId) && (
                        <button
                          onClick={() => {
                            onJumpToNode(item.nodeId);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-sky-700 dark:text-sky-400 hover:underline cursor-pointer shrink-0"
                        >
                          查看窗口
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    <div>
                      <h3 className="text-[13.5px] font-semibold text-primary leading-snug">
                        {item.title}
                      </h3>
                      <p className="mt-1.5 text-[12px] leading-relaxed text-secondary">
                        {item.summary}
                      </p>
                      <div className="mt-2 rounded-lg border border-hairline bg-elevated/50 p-2.5 text-[11.5px] leading-relaxed text-primary">
                        {item.detail}
                      </div>
                    </div>

                    {/* Quick action buttons */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {item.quickActions.map((act) => (
                        <button
                          key={act.id}
                          onClick={() => handleAction(item, act)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                            act.primary
                              ? isMachineOffline
                                ? 'bg-rose-600 text-white hover:bg-rose-500 font-semibold shadow-2xs'
                                : 'bg-amber-500 text-zinc-950 hover:bg-amber-400 font-semibold shadow-2xs'
                              : 'border border-hairline bg-elevated text-primary hover:bg-subtle'
                          }`}
                        >
                          {act.openDiffNodeId ? (
                            <FileDiff className="h-3.5 w-3.5" />
                          ) : act.machineLoginTarget ? (
                            <Terminal className="h-3.5 w-3.5" />
                          ) : act.appendAgentsMd ? (
                            <BookOpen className="h-3.5 w-3.5" />
                          ) : null}
                          {act.label}
                        </button>
                      ))}

                      {isMachineOffline && item.quickActions.some((a) => a.machineLoginTarget) && (
                        (() => {
                          const targetMachine = item.quickActions.find((a) => a.machineLoginTarget)?.machineLoginTarget;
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
                              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 font-mono-code text-[11.5px] text-primary hover:bg-elevated cursor-pointer"
                            >
                              {copiedLoginCmd === loginCmd ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                  已复制命令
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5 text-muted" />
                                  {loginCmd}
                                </>
                              )}
                            </button>
                          );
                        })()
                      )}

                      {!isMachineOffline && (
                        <button
                          onClick={() =>
                            setOpenCustomId((prev) => (prev === item.id ? null : item.id))
                          }
                          className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-secondary hover:text-primary hover:bg-elevated transition-colors cursor-pointer"
                        >
                          {item.severity === 'urgent' ? '自定义回复' : '提出修改建议'}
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
                        className="flex gap-2 pt-2 border-t border-hairline"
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
                          placeholder={`直接经 hc-core 回注给 ${item.nodeId}（Cmd+Enter 发送）...`}
                          className="flex-1 rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-[12px] text-primary focus:border-sky-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!(customReplies[item.id] ?? '').trim()}
                          className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 disabled:opacity-40 cursor-pointer"
                        >
                          <Send className="h-3.5 w-3.5" />
                          发送
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Resolved history */}
          {resolvedItems.length > 0 && (
            <div className="space-y-2.5 pt-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                已处理记录 ({resolvedItems.length})
              </div>
              {resolvedItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-hairline bg-surface/65 p-3.5 space-y-1.5 opacity-80"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-mono-code text-emerald-700 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已处理 · {item.nodeId}
                    </span>
                    <span className="font-mono-code text-muted">{item.timestamp}</span>
                  </div>
                  <div className="text-[12.5px] font-medium text-primary">{item.title}</div>
                  {item.resolvedNote && (
                    <div className="rounded bg-elevated/60 px-2.5 py-1.5 text-[11.5px] text-secondary">
                      回复：{item.resolvedNote}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
