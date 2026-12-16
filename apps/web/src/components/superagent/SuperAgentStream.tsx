import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Loader2,
  Send,
  Sparkles,
  Terminal,
  Undo2,
} from 'lucide-react';
import {
  Mission,
  MuhoNode,
  nodeDisplayName,
  SuperAgentEntry,
  SuperAgentHcStatus,
} from '../../types/muho';
import { MermaidDiagramBlock } from '../files/MermaidDiagramBlock';
import { isMermaidLanguage } from '../files/mermaidRenderer';

export interface SuperAgentStreamProps {
  entries: SuperAgentEntry[];
  hcStatus: SuperAgentHcStatus;
  compact?: boolean;
  missions: Mission[];
  focusMission: Mission | null;
  focusNode: MuhoNode | null;
  cancellingMessageId?: string | null;
  onCancelMessage?: (messageId: string, missionId?: string) => Promise<void> | void;
  onJumpToNode?: (missionId: string, nodeId: string | null) => void;
  onSelectStarterPrompt?: (promptText: string) => void;
}

type StreamSegment =
  | { type: 'single'; entry: SuperAgentEntry }
  | { type: 'folded_group'; id: string; entries: SuperAgentEntry[] };

function groupStreamEntries(entries: SuperAgentEntry[]): StreamSegment[] {
  const segments: StreamSegment[] = [];
  let foldedBuffer: SuperAgentEntry[] = [];

  const flushFolded = () => {
    const first = foldedBuffer[0];
    if (!first) return;
    segments.push({
      type: 'folded_group',
      id: `folded-${first.id}`,
      entries: foldedBuffer,
    });
    foldedBuffer = [];
  };

  for (const entry of entries) {
    if (entry.visibility === 'folded') {
      foldedBuffer.push(entry);
    } else {
      if (foldedBuffer.length > 0) {
        flushFolded();
      }
      segments.push({ type: 'single', entry });
    }
  }
  if (foldedBuffer.length > 0) {
    flushFolded();
  }
  return segments;
}

function formatEntryTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function renderInlineTokens(
  text: string,
  keyPrefix: string,
  missions: Mission[],
  defaultMissionId: string | null,
  onJumpToNode?: (missionId: string, nodeId: string | null) => void,
): React.ReactNode[] {
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|(?:^|(?<=\s))@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    const token = match[0];
    if (!token) continue;
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const tokenKey = `${keyPrefix}-${idx++}`;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code
          key={tokenKey}
          className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11.5px] text-primary"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={tokenKey} className="font-semibold text-primary">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (linkMatch && linkMatch[1] && linkMatch[2]) {
        nodes.push(
          <a
            key={tokenKey}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline underline-offset-2 hover:opacity-80"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('@')) {
      const clean = token.slice(1);
      const slashIdx = clean.indexOf('/');
      let resolvedMission: string | null = null;
      let resolvedNode: string | null = null;

      if (slashIdx > 0) {
        const mPart = clean.slice(0, slashIdx);
        const nPart = clean.slice(slashIdx + 1);
        const mHit = missions.find((m) => m.id === mPart);
        const nHit = mHit?.nodes.find((n) => n.id === nPart);
        if (mHit && nHit) {
          resolvedMission = mHit.id;
          resolvedNode = nHit.id;
        }
      } else {
        const preferred = defaultMissionId
          ? missions.find((m) => m.id === defaultMissionId)
          : undefined;
        const pHit = preferred?.nodes.find((n) => n.id === clean);
        if (preferred && pHit) {
          resolvedMission = preferred.id;
          resolvedNode = pHit.id;
        } else {
          for (const m of missions) {
            const nHit = m.nodes.find((n) => n.id === clean);
            if (nHit) {
              resolvedMission = m.id;
              resolvedNode = nHit.id;
              break;
            }
          }
        }
      }

      if (resolvedMission && resolvedNode && onJumpToNode) {
        const targetMissionId = resolvedMission;
        const targetNodeId = resolvedNode;
        nodes.push(
          <button
            key={tokenKey}
            type="button"
            onClick={() => onJumpToNode(targetMissionId, targetNodeId)}
            title={`点击跳转到节点 ${targetMissionId}/${targetNodeId}`}
            className="mx-0.5 inline-flex items-center gap-0.5 rounded-md border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[11.5px] font-medium text-primary hover:border-strong transition-colors cursor-pointer"
          >
            <span>{token}</span>
          </button>,
        );
      } else {
        nodes.push(
          <span
            key={tokenKey}
            className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11.5px] font-medium"
          >
            {token}
          </span>,
        );
      }
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

const CodeFenceBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      });
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-hairline bg-terminal text-zinc-200">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-1 text-[10.5px] font-mono-code text-zinc-400">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-100 transition-colors cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono-code text-[11.5px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const MarkdownContent: React.FC<{
  content: string;
  missions: Mission[];
  defaultMissionId: string | null;
  onJumpToNode?: (missionId: string, nodeId: string | null) => void;
}> = ({ content, missions, defaultMissionId, onJumpToNode }) => {
  const blocks = useMemo(() => {
    const parts: Array<
      | { kind: 'code'; lang: string; code: string }
      | { kind: 'text'; text: string }
    > = [];
    const fenceRegex = /```([A-Za-z0-9_-]*)\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = fenceRegex.exec(content)) !== null) {
      if (match.index > lastIndex) {
        parts.push({ kind: 'text', text: content.slice(lastIndex, match.index) });
      }
      parts.push({
        kind: 'code',
        lang: match[1] ?? '',
        code: (match[2] ?? '').replace(/\n$/, ''),
      });
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < content.length) {
      parts.push({ kind: 'text', text: content.slice(lastIndex) });
    }
    return parts;
  }, [content]);

  return (
    <div className="space-y-2 text-[13px] leading-relaxed text-primary break-words">
      {blocks.map((block, bIdx) => {
        if (block.kind === 'code') {
          if (isMermaidLanguage(block.lang)) {
            return <MermaidDiagramBlock key={`mermaid-${bIdx}`} code={block.code} compact />;
          }
          return <CodeFenceBlock key={`code-${bIdx}`} lang={block.lang} code={block.code} />;
        }

        const lines = block.text.split('\n');
        const elements: React.ReactNode[] = [];
        let listItems: React.ReactNode[] = [];

        const flushList = (keySuffix: number) => {
          if (listItems.length === 0) return;
          elements.push(
            <ul key={`ul-${bIdx}-${keySuffix}`} className="ml-4 list-disc space-y-1">
              {listItems}
            </ul>,
          );
          listItems = [];
        };

        lines.forEach((rawLine, lIdx) => {
          const line = rawLine.trimEnd();
          if (!line.trim()) {
            flushList(lIdx);
            return;
          }

          const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
          if (headingMatch && headingMatch[1] && headingMatch[2]) {
            flushList(lIdx);
            const level = headingMatch[1].length;
            const cls =
              level === 1
                ? 'mt-2 text-[14.5px] font-semibold text-primary'
                : level === 2
                  ? 'mt-1.5 text-[13.5px] font-semibold text-primary'
                  : 'mt-1 text-[13px] font-semibold text-primary';
            elements.push(
              <div key={`h-${bIdx}-${lIdx}`} className={cls}>
                {renderInlineTokens(
                  headingMatch[2],
                  `h-${bIdx}-${lIdx}`,
                  missions,
                  defaultMissionId,
                  onJumpToNode,
                )}
              </div>,
            );
            return;
          }

          const listMatch = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line.trimStart());
          if (listMatch && listMatch[1]) {
            listItems.push(
              <li key={`li-${bIdx}-${lIdx}`} className="text-primary">
                {renderInlineTokens(
                  listMatch[1],
                  `li-${bIdx}-${lIdx}`,
                  missions,
                  defaultMissionId,
                  onJumpToNode,
                )}
              </li>,
            );
            return;
          }

          flushList(lIdx);

          if (line.startsWith('> ')) {
            elements.push(
              <blockquote
                key={`bq-${bIdx}-${lIdx}`}
                className="border-l-2 border-strong pl-3 text-[12.5px] text-secondary"
              >
                {renderInlineTokens(
                  line.slice(2),
                  `bq-${bIdx}-${lIdx}`,
                  missions,
                  defaultMissionId,
                  onJumpToNode,
                )}
              </blockquote>,
            );
            return;
          }

          elements.push(
            <p key={`p-${bIdx}-${lIdx}`} className="whitespace-pre-wrap">
              {renderInlineTokens(
                line,
                `p-${bIdx}-${lIdx}`,
                missions,
                defaultMissionId,
                onJumpToNode,
              )}
            </p>,
          );
        });

        flushList(lines.length);
        return <React.Fragment key={`txt-${bIdx}`}>{elements}</React.Fragment>;
      })}
    </div>
  );
};

function getDeliveryStatusBadge(statusRaw: unknown): {
  label: string;
  badgeClass: string;
  cancellable: boolean;
} {
  const status = typeof statusRaw === 'string' ? statusRaw : 'pending';
  if (status === 'cancelled') {
    return {
      label: '已撤回',
      badgeClass: 'border-hairline bg-rail text-muted line-through',
      cancellable: false,
    };
  }
  if (status === 'delivered' || status === 'read') {
    return {
      label: '已送达',
      badgeClass:
        'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      cancellable: false,
    };
  }
  if (status === 'delivering') {
    return {
      label: '投递中',
      badgeClass: 'border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300',
      cancellable: false,
    };
  }
  if (status === 'queued') {
    return {
      label: '等待节点空闲',
      badgeClass: 'border-amber-500/30 bg-amber-500/12 text-amber-800 dark:text-amber-300',
      cancellable: true,
    };
  }
  return {
    label: '待投递',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    cancellable: true,
  };
}

export const SuperAgentStream: React.FC<SuperAgentStreamProps> = ({
  entries,
  hcStatus,
  compact = false,
  missions,
  focusMission,
  focusNode,
  cancellingMessageId,
  onCancelMessage,
  onJumpToNode,
  onSelectStarterPrompt,
}) => {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [stickToBottom, setStickToBottom] = useState(true);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const segments = useMemo(() => groupStreamEntries(entries), [entries]);

  useEffect(() => {
    if (!stickToBottom) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [entries.length, hcStatus, stickToBottom]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distanceFromBottom < 56);
  };

  const scrollToBottom = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setStickToBottom(true);
  };

  const starterPrompts = useMemo(() => {
    const list: Array<{ label: string; prompt: string }> = [];
    if (focusMission && focusNode) {
      list.push({
        label: `查看 @${focusNode.id} 当前进展`,
        prompt: `帮我看一下 @${focusNode.id} 最近在做什么、有没有遇到阻塞？`,
      });
    } else if (focusMission) {
      list.push({
        label: `盘点 ${focusMission.name} 进度`,
        prompt: `帮我盘点一下当前 Mission (${focusMission.id}) 各节点与看板的最新进度。`,
      });
    }
    if (missions.length > 0) {
      list.push({
        label: '全局巡检所有 Mission',
        prompt: '帮我快速巡检所有 Mission 的活跃节点与待处理事项，给出简明汇报。',
      });
    }
    list.push({
      label: '规划并拆解新任务',
      prompt: '我想规划一项新开发任务，请先帮我梳理拆分方案与节点分工建议。',
    });
    return list;
  }, [missions.length, focusMission?.id, focusMission?.name, focusNode?.id]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-canvas">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`flex-1 overflow-y-auto ${compact ? 'px-3 py-3' : 'px-5 py-4'}`}
      >
        {segments.length === 0 ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center py-8 text-center select-none">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-hairline bg-rail text-accent shadow-2xs">
              <Sparkles className="h-5 w-5" />
            </div>
            <h3 className="mt-3.5 text-[15px] font-semibold text-primary">
              SuperAgent 全局总控路由
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-secondary">
              常驻在所有 Mission 之上：轻量状态问询秒级直答，重型编码任务通过{' '}
              <code className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[11.5px] text-primary">
                @节点
              </code>{' '}
              异步委派；你依然随时可在左侧切换并直接操控任意单节点。
            </p>

            {focusMission && (
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-hairline bg-rail/80 px-3 py-1 text-[11px] text-secondary">
                <span>当前感知焦点：</span>
                <span className="font-mono-code font-medium text-primary">
                  {focusMission.name}
                  {focusNode ? ` / ${nodeDisplayName(focusNode)}` : ''}
                </span>
              </div>
            )}

            {onSelectStarterPrompt && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                {starterPrompts.map((sp) => (
                  <button
                    key={sp.label}
                    type="button"
                    onClick={() => onSelectStarterPrompt(sp.prompt)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-primary hover:border-strong hover:bg-elevated transition-colors cursor-pointer"
                  >
                    <span>{sp.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-3.5">
            {segments.map((seg) => {
              if (seg.type === 'folded_group') {
                const isOpen = Boolean(expandedGroups[seg.id]);
                const toolSteps = seg.entries.filter((e) => e.kind === 'tool_loop').length;
                const silentAcks = seg.entries.filter((e) => e.kind === 'silent_ack').length;
                const summaryParts: string[] = [];
                if (toolSteps > 0) summaryParts.push(`${toolSteps} 步静默只读巡检`);
                if (silentAcks > 0) summaryParts.push(`${silentAcks} 次静默状态确认`);
                const label =
                  summaryParts.length > 0
                    ? `已折叠 ${summaryParts.join(' · ')}`
                    : `已折叠 ${seg.entries.length} 条后台动作`;

                return (
                  <div key={seg.id} className="my-1">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedGroups((prev) => ({ ...prev, [seg.id]: !isOpen }))
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-rail/70 px-2.5 py-1 text-[11px] text-muted hover:bg-elevated hover:text-secondary transition-colors cursor-pointer"
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3 w-3 shrink-0" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0" />
                      )}
                      <Terminal className="h-3 w-3 shrink-0" />
                      <span>{label}</span>
                    </button>

                    {isOpen && (
                      <div className="mt-1.5 space-y-1 rounded-xl border border-hairline bg-rail/50 p-2.5 font-mono-code text-[11px] text-secondary">
                        {seg.entries.map((fe) => (
                          <div key={fe.id} className="flex items-start justify-between gap-2">
                            <span className="truncate">{fe.content}</span>
                            <span className="shrink-0 text-[10px] text-muted">
                              {formatEntryTime(fe.created_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }

              const { entry } = seg;
              const timeStr = formatEntryTime(entry.created_at);

              // 1. System / Epoch Divider
              if (entry.kind === 'system') {
                return (
                  <div
                    key={entry.id}
                    className="flex items-center justify-center gap-2 py-1.5 text-[11px] text-muted"
                  >
                    <span className="h-px flex-1 bg-[var(--border-hairline)]" />
                    <span className="rounded-full border border-hairline bg-rail px-2.5 py-0.5">
                      {entry.content}
                    </span>
                    <span className="h-px flex-1 bg-[var(--border-hairline)]" />
                  </div>
                );
              }

              // 2. Delegation Settled Event Milestone
              if (entry.kind === 'delegation_event' || entry.role === 'event') {
                return (
                  <div
                    key={entry.id}
                    className="flex items-center gap-2 rounded-xl border border-hairline bg-rail/60 px-3 py-2 text-[11.5px] text-secondary"
                  >
                    <Clock className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span className="min-w-0 flex-1 truncate">{entry.content}</span>
                    {timeStr && (
                      <span className="shrink-0 font-mono-code text-[10px] text-muted">
                        {timeStr}
                      </span>
                    )}
                  </div>
                );
              }

              // 3. Inline Delivery Tracking Card (with 1-click Cancel)
              if (entry.kind === 'delivery_track') {
                const missionId =
                  typeof entry.meta.mission_id === 'string'
                    ? entry.meta.mission_id
                    : entry.focus_mission_id;
                const toNode =
                  typeof entry.meta.to_node === 'string'
                    ? entry.meta.to_node
                    : entry.focus_node_id;
                const preview =
                  typeof entry.meta.preview === 'string' && entry.meta.preview
                    ? entry.meta.preview
                    : entry.content;
                const badge = getDeliveryStatusBadge(entry.meta.status);
                const messageId = entry.linked_message_id;
                const isCancelling =
                  Boolean(messageId) && cancellingMessageId === messageId;

                return (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-hairline bg-rail/65 p-3 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Send className="h-3.5 w-3.5 shrink-0 text-accent" />
                        <span className="text-[11.5px] font-medium text-secondary">
                          协同投递
                        </span>
                        {missionId && toNode ? (
                          <button
                            type="button"
                            onClick={() => onJumpToNode?.(missionId, toNode)}
                            title={`跳转到节点 ${missionId}/${toNode}`}
                            className="inline-flex items-center gap-0.5 rounded-md border border-hairline bg-surface px-1.5 py-0.5 font-mono-code text-[11px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                          >
                            <span>
                              @{missionId}/{toNode}
                            </span>
                            <ArrowUpRight className="h-3 w-3 text-muted" />
                          </button>
                        ) : (
                          <span className="font-mono-code text-[11px] text-primary">
                            {toNode ? `@${toNode}` : '目标节点'}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${badge.badgeClass}`}
                        >
                          {badge.label}
                        </span>
                        {badge.cancellable && messageId && onCancelMessage && (
                          <button
                            type="button"
                            disabled={isCancelling}
                            onClick={() =>
                              void onCancelMessage(messageId, missionId ?? undefined)
                            }
                            title="该消息尚未送入目标终端，点击一键撤回"
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[10.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            {isCancelling ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Undo2 className="h-3 w-3" />
                            )}
                            <span>撤回</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {preview && (
                      <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-[12px] leading-relaxed text-secondary">
                        {preview}
                      </p>
                    )}
                  </div>
                );
              }

              // 4. User Turn Bubble
              if (entry.role === 'user') {
                return (
                  <div key={entry.id} className="flex flex-col items-end">
                    <div className="max-w-[88%] rounded-2xl rounded-tr-sm border border-hairline bg-elevated px-3.5 py-2.5 text-[13px] leading-relaxed text-primary shadow-2xs">
                      <p className="whitespace-pre-wrap break-words">
                        {renderInlineTokens(
                          entry.content,
                          `usr-${entry.id}`,
                          missions,
                          entry.focus_mission_id,
                          onJumpToNode,
                        )}
                      </p>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 px-1 text-[10px] text-muted">
                      {entry.focus_mission_id && (
                        <span className="font-mono-code">
                          {entry.focus_mission_id}
                          {entry.focus_node_id ? `/${entry.focus_node_id}` : ''}
                        </span>
                      )}
                      {timeStr && <span className="font-mono-code">{timeStr}</span>}
                    </div>
                  </div>
                );
              }

              // 5. Assistant Turn Card
              return (
                <div key={entry.id} className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-hairline bg-rail text-accent">
                    <Bot className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="rounded-2xl rounded-tl-sm border border-hairline bg-surface px-3.5 py-2.5 shadow-2xs">
                      <MarkdownContent
                        content={entry.content}
                        missions={missions}
                        defaultMissionId={entry.focus_mission_id ?? focusMission?.id ?? null}
                        onJumpToNode={onJumpToNode}
                      />
                    </div>
                    {timeStr && (
                      <div className="mt-1 px-1 font-mono-code text-[10px] text-muted">
                        SuperAgent · {timeStr}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {hcStatus === 'working' && (
              <div className="flex items-center gap-2 px-1 py-1 text-[12px] text-secondary">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                <span>SuperAgent 正在路由与思考…</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Floating Scroll-to-Bottom Pill */}
      {!stickToBottom && segments.length > 0 && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="absolute bottom-3 right-4 inline-flex h-7 items-center gap-1 rounded-full border border-strong bg-surface px-2.5 text-[11px] font-medium text-primary shadow-md hover:bg-elevated transition-colors cursor-pointer"
        >
          <ArrowDown className="h-3 w-3" />
          <span>最新消息</span>
        </button>
      )}
    </div>
  );
};
