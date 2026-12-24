import { tr, getLocale } from '../../i18n';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Reply,
  Sparkles,
  Undo2,
} from 'lucide-react';
import {
  Mission,
  MuhoNode,
  SuperAgentEntry,
  SuperAgentHcStatus,
  botReplyPreview,
} from '../../types/muho';
import { MermaidDiagramBlock } from '../files/MermaidDiagramBlock';
import { isMermaidLanguage } from '../files/mermaidRenderer';
import { WorkingSpinner } from '../StatusBadge';
import { messageQueueHint } from '../../utils/messageQueue';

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
  onReply?: (entryId: string) => void;
}

type StreamSegment =
  | { type: 'single'; entry: SuperAgentEntry }
  | { type: 'folded_group'; id: string; entries: SuperAgentEntry[] }
  | { type: 'narration_group'; id: string; entries: SuperAgentEntry[] };

function isAssistantChatEntry(entry: SuperAgentEntry): boolean {
  return entry.role === 'assistant' && entry.kind === 'chat' && entry.visibility !== 'folded';
}

function groupStreamEntries(entries: SuperAgentEntry[]): StreamSegment[] {
  const segments: StreamSegment[] = [];
  let foldedBuffer: SuperAgentEntry[] = [];
  let chatBuffer: SuperAgentEntry[] = [];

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

  const flushAssistantChats = () => {
    if (chatBuffer.length === 0) return;
    // When a single turn emits 3+ assistant narration entries (e.g. step-by-step tool
    // monologue), collapse earlier progress notes so the final reply stays clean and prominent.
    if (chatBuffer.length >= 3) {
      const earlier = chatBuffer.slice(0, -1);
      const finalEntry = chatBuffer[chatBuffer.length - 1]!;
      const firstEarlier = earlier[0]!;
      segments.push({
        type: 'narration_group',
        id: `narr-${firstEarlier.id}`,
        entries: earlier,
      });
      segments.push({ type: 'single', entry: finalEntry });
    } else {
      for (const e of chatBuffer) {
        segments.push({ type: 'single', entry: e });
      }
    }
    chatBuffer = [];
  };

  for (const entry of entries) {
    if (entry.visibility === 'folded' && entry.role !== 'user') {
      flushAssistantChats();
      foldedBuffer.push(entry);
    } else if (isAssistantChatEntry(entry)) {
      flushFolded();
      // Adjacent replies from different tasks are independently actionable.
      if (chatBuffer[0]?.reply_to_id !== entry.reply_to_id) flushAssistantChats();
      chatBuffer.push(entry);
    } else {
      flushFolded();
      flushAssistantChats();
      segments.push({ type: 'single', entry });
    }
  }
  flushFolded();
  flushAssistantChats();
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
  onDarkBubble = false,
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
          className={`rounded-md px-1.5 py-0.5 font-mono-code text-[12px] ${
            onDarkBubble
              ? 'bg-white/15 dark:bg-black/15'
              : 'border border-hairline bg-surface text-primary'
          }`}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={tokenKey} className="font-semibold">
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
      let resolvedMissionName: string | null = null;
      let resolvedNode: string | null = null;

      if (slashIdx > 0) {
        const mPart = clean.slice(0, slashIdx);
        const nPart = clean.slice(slashIdx + 1);
        const mHit = missions.find(
          (m) => m.id === mPart || m.id.toLowerCase() === mPart.toLowerCase(),
        );
        const nHit = mHit?.nodes.find(
          (n) => n.id === nPart || n.id.toLowerCase() === nPart.toLowerCase(),
        );
        if (mHit && nHit) {
          resolvedMission = mHit.id;
          resolvedMissionName = mHit.name;
          resolvedNode = nHit.id;
        }
      } else {
        const preferred = defaultMissionId
          ? missions.find((m) => m.id === defaultMissionId)
          : undefined;
        const pHit = preferred?.nodes.find(
          (n) => n.id === clean || n.id.toLowerCase() === clean.toLowerCase(),
        );
        const missionHit = missions.find(
          (m) => m.id === clean || m.id.toLowerCase() === clean.toLowerCase(),
        );
        if (preferred && pHit) {
          resolvedMission = preferred.id;
          resolvedMissionName = preferred.name;
          resolvedNode = pHit.id;
        } else if (missionHit) {
          resolvedMission = missionHit.id;
          resolvedMissionName = missionHit.name;
          resolvedNode = null;
        } else {
          for (const m of missions) {
            const nHit = m.nodes.find(
              (n) => n.id === clean || n.id.toLowerCase() === clean.toLowerCase(),
            );
            if (nHit) {
              resolvedMission = m.id;
              resolvedMissionName = m.name;
              resolvedNode = nHit.id;
              break;
            }
          }
        }
      }

      const isMissionMention = Boolean(resolvedMission && !resolvedNode);
      const mentionCls = onDarkBubble
        ? 'font-medium underline underline-offset-2 decoration-current/60 hover:opacity-85 cursor-pointer'
        : isMissionMention
          ? 'font-medium text-violet-600 dark:text-violet-400 hover:underline underline-offset-2 cursor-pointer'
          : 'font-medium text-sky-600 dark:text-sky-400 hover:underline underline-offset-2 cursor-pointer';

      if (resolvedMission && onJumpToNode) {
        const targetMissionId = resolvedMission;
        const targetNodeId = resolvedNode;
        nodes.push(
          <button
            key={tokenKey}
            type="button"
            onClick={() => onJumpToNode(targetMissionId, targetNodeId)}
            title={
              targetNodeId
                ? tr('跳转到节点 {0}/{1}', targetMissionId, targetNodeId)
                : tr('跳转到 Mission {0}', resolvedMissionName ?? targetMissionId)
            }
            className={mentionCls}
          >
            {token}
          </button>,
        );
      } else {
        nodes.push(
          <span
            key={tokenKey}
            className={
              onDarkBubble
                ? 'font-medium opacity-90'
                : isMissionMention
                  ? 'font-medium text-violet-600 dark:text-violet-400'
                  : 'font-medium text-sky-600 dark:text-sky-400'
            }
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
          <span>{copied ? tr('已复制') : tr('复制')}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono-code text-[12px] leading-relaxed">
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
    <div className="space-y-2 text-[14px] leading-[1.6] text-primary break-words">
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
            <ul key={`ul-${bIdx}-${keySuffix}`} className="my-1 ml-4 list-disc space-y-1">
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
                ? 'pt-2 first:pt-0 text-[15px] font-semibold text-primary'
                : 'pt-1.5 first:pt-0 text-[13.5px] font-semibold text-primary';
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
                className="border-l-2 border-strong pl-3 text-[13.5px] text-secondary"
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

function getDeliveryStatusMeta(statusRaw: unknown, target?: MuhoNode): {
  label: string;
  textClass: string;
  cancellable: boolean;
  delivered: boolean;
} {
  const status = typeof statusRaw === 'string' ? statusRaw : 'pending';
  if (status === 'cancelled') {
    return {
      label: tr('已撤回'),
      textClass: 'text-muted line-through',
      cancellable: false,
      delivered: false,
    };
  }
  if (status === 'unconfirmed' || status === 'failed') {
    return {
      label: status === 'failed' ? tr('投递失败') : tr('已写入终端，启动未确认'),
      textClass: 'text-orange-600 dark:text-orange-400',
      cancellable: false,
      delivered: false,
    };
  }
  if (status === 'delivered' || status === 'read' || status === 'completed') {
    return {
      label: status === 'completed' ? tr('节点回合已结束') : tr('已送达'),
      textClass: 'text-emerald-600 dark:text-emerald-400',
      cancellable: false,
      delivered: true,
    };
  }
  if (status === 'delivering') {
    return {
      label: tr('投递中'),
      textClass: 'text-sky-600 dark:text-sky-400',
      cancellable: false,
      delivered: false,
    };
  }
  if (status === 'queued') {
    return {
      label: messageQueueHint(target),
      textClass: 'text-orange-600 dark:text-orange-400',
      cancellable: true,
      delivered: false,
    };
  }
  return {
    label: tr('待投递'),
    textClass: 'text-muted',
    cancellable: status === 'pending',
    delivered: false,
  };
}

function getSegmentSide(seg: StreamSegment): 'user' | 'bot' | 'center' {
  if (seg.type === 'folded_group' || seg.type === 'narration_group') return 'bot';
  if (seg.entry.kind === 'system') return 'center';
  if (seg.entry.role === 'user') return 'user';
  return 'bot';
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
  onReply,
}) => {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [stickToBottom, setStickToBottom] = useState(true);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lastUserEntryIdRef = useRef<string | null>(null);

  // Always enforce chronological (created_at, id) order defensively before grouping
  const orderedEntries = useMemo(
    () =>
      [...entries].sort(
        (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
      ),
    [entries],
  );
  const segments = useMemo(() => groupStreamEntries(orderedEntries), [orderedEntries]);
  const entriesById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);

  const latestUserEntryId = useMemo(() => {
    for (let i = orderedEntries.length - 1; i >= 0; i -= 1) {
      const e = orderedEntries[i];
      if (e && e.role === 'user') return e.id;
    }
    return null;
  }, [orderedEntries]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const isNewUserMessage =
      latestUserEntryId !== null && latestUserEntryId !== lastUserEntryIdRef.current;
    lastUserEntryIdRef.current = latestUserEntryId;
    if (isNewUserMessage) {
      setStickToBottom(true);
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (!stickToBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [orderedEntries.length, latestUserEntryId, hcStatus, stickToBottom]);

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
        label: tr('看看 @{0} 进度', focusNode.id),
        prompt: tr('帮我看一下 @{0} 最近在做什么、有没有遇到阻塞？', focusNode.id),
      });
    } else if (focusMission) {
      list.push({
        label: tr('盘点 {0}', focusMission.name),
        prompt: tr('帮我盘点一下当前 Mission ({0}) 各节点与看板的最新进度。', focusMission.id),
      });
    }
    if (missions.length > 0) {
      list.push({
        label: tr('巡检所有 Mission'),
        prompt: tr('帮我快速巡检所有 Mission 的活跃节点与待处理事项，给出简明汇报。'),
      });
    }
    list.push({
      label: tr('拆解新任务'),
      prompt: tr('我想规划一项新开发任务，请先帮我梳理拆分方案与节点分工建议。'),
    });
    return list;
  }, [getLocale(), missions.length, focusMission?.id, focusMission?.name, focusNode?.id]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-canvas">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`flex-1 overflow-y-auto ${compact ? 'px-3 py-4' : 'px-4 sm:px-6 py-6'}`}
      >
        {segments.length === 0 ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center py-8 text-center select-none">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-elevated text-primary">
              <Sparkles className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-[16px] font-semibold tracking-tight text-primary">
              {tr('Muho Bot 全局总管')}
            </h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
              {tr('直接发消息问进度，或用 @节点 委派任务。')}
            </p>

            {onSelectStarterPrompt && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                {starterPrompts.map((sp) => (
                  <button
                    key={sp.label}
                    type="button"
                    onClick={() => onSelectStarterPrompt(sp.prompt)}
                    className="inline-flex h-9 items-center rounded-full border border-hairline bg-surface px-4 text-[13px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                  >
                    {sp.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-3xl">
            {segments.map((seg, idx) => {
              const prevSide = idx > 0 && segments[idx - 1] ? getSegmentSide(segments[idx - 1]!) : null;
              const side = getSegmentSide(seg);
              const spacingCls =
                idx === 0 ? '' : prevSide === side ? 'mt-1.5' : 'mt-5';

              if (seg.type === 'folded_group') {
                const isOpen = Boolean(expandedGroups[seg.id]);
                const toolSteps = seg.entries.filter((e) => e.kind === 'tool_loop').length;
                const silentAcks = seg.entries.filter((e) => e.kind === 'silent_ack').length;
                const summaryParts: string[] = [];
                if (toolSteps > 0) summaryParts.push(tr('{0} 步静默只读巡检', toolSteps));
                if (silentAcks > 0) summaryParts.push(tr('{0} 次静默状态确认', silentAcks));
                const label =
                  summaryParts.length > 0
                    ? summaryParts.join(' · ')
                    : tr('{0} 条后台动作', seg.entries.length);

                return (
                  <div key={seg.id} className={spacingCls}>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedGroups((prev) => ({ ...prev, [seg.id]: !isOpen }))
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11.5px] text-muted hover:text-secondary transition-colors cursor-pointer"
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3 w-3 shrink-0" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0" />
                      )}
                      <span>{label}</span>
                    </button>

                    {isOpen && (
                      <div className="mt-1 max-w-[85%] space-y-1 rounded-2xl bg-elevated px-3.5 py-2.5 font-mono-code text-[11.5px] text-secondary">
                        {seg.entries.map((fe) => (
                          <div key={fe.id} className="flex items-start justify-between gap-2">
                            <span className="truncate">{fe.content}</span>
                            <span className="shrink-0 text-[10.5px] text-muted">
                              {formatEntryTime(fe.created_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }

              if (seg.type === 'narration_group') {
                const isOpen = Boolean(expandedGroups[seg.id]);
                return (
                  <div key={seg.id} className={spacingCls}>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedGroups((prev) => ({ ...prev, [seg.id]: !isOpen }))
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[12px] text-muted hover:text-secondary transition-colors cursor-pointer"
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{isOpen ? tr('收起') : tr('查看')} {seg.entries.length} {tr('条执行过程')}</span>
                    </button>

                    {isOpen && (
                      <div className="mt-1.5 max-w-[85%] space-y-2 rounded-2xl border border-hairline bg-rail px-4 py-3 text-[13px] leading-relaxed text-secondary">
                        {seg.entries.map((ne) => (
                          <div key={ne.id} className="border-b border-hairline pb-2 last:border-b-0 last:pb-0">
                            <MarkdownContent
                              content={ne.content}
                              missions={missions}
                              defaultMissionId={ne.focus_mission_id ?? focusMission?.id ?? null}
                              onJumpToNode={onJumpToNode}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }

              const { entry } = seg;
              const timeStr = formatEntryTime(entry.created_at);
              const quoted = entry.reply_to_id ? entriesById.get(entry.reply_to_id) : null;
              const previous = segments[idx - 1];
              const showQuote = quoted && quoted.visibility !== 'folded' &&
                (entry.role === 'user' || (previous?.type === 'single' &&
                  previous.entry.id !== quoted.id && previous.entry.reply_to_id !== quoted.id));
              const quote = showQuote && (
                <div className="mb-1 truncate border-l-2 border-current pl-2 text-xs opacity-75">
                  {botReplyPreview(quoted)}
                </div>
              );
              const replyButton = onReply && (
                <button
                  type="button"
                  title={tr('引用回复')}
                  aria-label={tr('引用回复')}
                  onClick={() => onReply(entry.id)}
                  className="mx-0.5 shrink-0 self-end rounded-full p-2 text-muted hover:bg-elevated hover:text-primary focus-visible:text-primary"
                >
                  <Reply className="h-3.5 w-3.5" />
                </button>
              );

              // 1. System / Epoch Divider
              if (entry.kind === 'system') {
                return (
                  <div
                    key={entry.id}
                    className={`${spacingCls} flex items-center justify-center py-2 text-[11.5px] text-muted`}
                  >
                    <span>{entry.content}</span>
                  </div>
                );
              }

              // 2. Delegation Settled Event — compact soft status bubble like screenshot ✓ line
              if (entry.kind === 'delegation_event' || entry.role === 'event') {
                return (
                  <div key={entry.id} className={`${spacingCls} flex justify-start`}>
                    <div
                      title={timeStr || undefined}
                      className="inline-flex max-w-[85%] items-start gap-1.5 rounded-[20px] bg-elevated px-4 py-2 text-[13.5px] leading-snug text-primary"
                    >
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" />
                      <span className="min-w-0 break-words">
                        {renderInlineTokens(
                          entry.content,
                          `evt-${entry.id}`,
                          missions,
                          entry.focus_mission_id ?? focusMission?.id ?? null,
                          onJumpToNode,
                        )}
                      </span>
                    </div>
                  </div>
                );
              }

              // 3. Inline Delivery Tracking — sleek compact bubble with inline @link & 1-click undo
              if (entry.kind === 'delivery_track') {
                const missionId =
                  typeof entry.meta.mission_id === 'string'
                    ? entry.meta.mission_id
                    : entry.focus_mission_id;
                const toNode =
                  typeof entry.meta.to_node === 'string'
                    ? entry.meta.to_node
                    : entry.focus_node_id;
                const preview = botReplyPreview(entry);
                const target = entry.meta.status === 'queued'
                  ? missions.find((m) => m.id === missionId)?.nodes.find((n) => n.id === toNode)
                  : undefined;
                const meta = getDeliveryStatusMeta(entry.meta.status, target);
                const messageId = entry.linked_message_id;
                const isCancelling =
                  Boolean(messageId) && cancellingMessageId === messageId;

                return (
                  <div key={entry.id} className={`${spacingCls} flex justify-start`}>
                    <div className="inline-flex min-w-0 max-w-[85%] flex-col gap-0.5 rounded-[20px] bg-elevated px-4 py-2.5 text-[13.5px] leading-snug text-primary">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        {meta.delivered && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        )}
                        {missionId && toNode ? (
                          <button
                            type="button"
                            onClick={() => onJumpToNode?.(missionId, toNode)}
                            title={tr('跳转到节点 {0}/{1}', missionId, toNode)}
                            className="font-semibold text-sky-600 dark:text-sky-400 hover:underline underline-offset-2 cursor-pointer"
                          >
                            @{missionId}/{toNode}
                          </button>
                        ) : (
                          <span className="font-semibold text-primary">
                            {toNode ? `@${toNode}` : tr('目标节点')}
                          </span>
                        )}
                        <span className="text-muted">→</span>
                        <span className={`text-[12.5px] font-medium ${meta.textClass}`}>
                          {meta.label}
                        </span>
                        {meta.cancellable && messageId && onCancelMessage && (
                          <button
                            type="button"
                            disabled={isCancelling}
                            onClick={() =>
                              void onCancelMessage(messageId, missionId ?? undefined)
                            }
                            title={tr('该消息尚未送入目标终端，点击撤回')}
                            className="ml-1 inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            {isCancelling ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Undo2 className="h-3 w-3" />
                            )}
                            <span>{tr('撤回')}</span>
                          </button>
                        )}
                      </div>
                      {preview && (
                        <button
                          type="button"
                          aria-expanded={Boolean(expandedGroups[entry.id])}
                          title={expandedGroups[entry.id] ? tr('收起指令') : tr('展开指令')}
                          onClick={() => setExpandedGroups((prev) => ({
                            ...prev,
                            [entry.id]: !prev[entry.id],
                          }))}
                          className="cursor-pointer text-left text-[12.5px] leading-relaxed text-secondary hover:text-primary"
                        >
                          <span className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${expandedGroups[entry.id] ? 'block' : 'line-clamp-2'}`}>
                            {preview}
                          </span>
                        </button>
                      )}
                    </div>
                    {replyButton}
                  </div>
                );
              }

              // 4. User Message — right-aligned solid dark pill bubble (matches reference screenshot)
              if (entry.role === 'user') {
                const hoverTitle = [
                  entry.focus_mission_id
                    ? `${entry.focus_mission_id}${entry.focus_node_id ? `/${entry.focus_node_id}` : ''}`
                    : null,
                  timeStr || null,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <div key={entry.id} className={`${spacingCls} flex justify-end`}>
                    {replyButton}
                    <div
                      title={hoverTitle || undefined}
                      className="min-w-0 max-w-[82%] rounded-[22px] bg-accent px-4 py-2.5 text-[14px] leading-snug text-[var(--accent-fg)]"
                    >
                      {quote}
                      {typeof entry.meta.source === 'string' && entry.meta.source.startsWith('feishu:') && (
                        <div className="mb-1 text-[11px] opacity-80">{tr('飞书私聊')}</div>
                      )}
                      <p className="whitespace-pre-wrap break-words">
                        {renderInlineTokens(
                          entry.content,
                          `usr-${entry.id}`,
                          missions,
                          entry.focus_mission_id,
                          onJumpToNode,
                          true,
                        )}
                      </p>
                    </div>
                  </div>
                );
              }

              // 5. Assistant Message — clean left-aligned soft bubble, no avatar/header noise
              return (
                <div key={entry.id} className={`${spacingCls} flex justify-start`}>
                  <div
                    title={timeStr || undefined}
                    className="min-w-0 max-w-[82%] rounded-[22px] bg-elevated px-4 py-2.5 text-primary"
                  >
                    {quote}
                    <MarkdownContent
                      content={entry.content}
                      missions={missions}
                      defaultMissionId={entry.focus_mission_id ?? focusMission?.id ?? null}
                      onJumpToNode={onJumpToNode}
                    />
                  </div>
                  {replyButton}
                </div>
              );
            })}

            {hcStatus === 'working' && (
              <div className="mt-2 flex justify-start">
                <div className="inline-flex items-center gap-2 rounded-[22px] bg-elevated px-4 py-2.5 text-[13.5px] text-secondary">
                  <WorkingSpinner size="sm" title="thinking" />
                  <span>{tr('思考中…')}</span>
                </div>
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
          className="absolute bottom-3 right-5 inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] font-medium text-primary shadow-md hover:bg-elevated transition-colors cursor-pointer"
        >
          <ArrowDown className="h-3.5 w-3.5" />
          <span>{tr('最新消息')}</span>
        </button>
      )}
    </div>
  );
};
