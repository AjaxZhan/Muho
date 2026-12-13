import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, AtSign, Loader2, Target } from 'lucide-react';
import {
  Mission,
  MuhoNode,
  nodeDisplayName,
  SuperAgentMention,
} from '../../types/muho';
import { StatusDot } from '../StatusBadge';

export interface MentionCandidate {
  key: string;
  missionId: string;
  missionName: string;
  node: MuhoNode;
  displayName: string;
  token: string;
  isFocusedMission: boolean;
}

export interface MentionComposerProps {
  missions: Mission[];
  focusMission: Mission | null;
  focusNode: MuhoNode | null;
  disabled?: boolean;
  sending?: boolean;
  compact?: boolean;
  prefillRequest?: { text: string; nonce: number } | null;
  onSend: (params: {
    text: string;
    mentions: SuperAgentMention[];
    focusMissionId: string | null;
    focusNodeId: string | null;
  }) => Promise<void> | void;
}

export function extractMentionsFromText(
  text: string,
  missions: Mission[],
  focusMissionId: string | null,
): SuperAgentMention[] {
  const results: SuperAgentMention[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|\s)(@([A-Za-z0-9._-]+)(?:\/([A-Za-z0-9._-]+))?)(?=\s|$|[，。！？、,.;:!?)])/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1];
    const partA = match[2];
    const partB = match[3];
    if (!raw || !partA) continue;

    let resolvedMissionId: string | null = null;
    let resolvedNodeId: string | null = null;

    if (partB) {
      const targetMission = missions.find(
        (m) => m.id === partA || m.id.toLowerCase() === partA.toLowerCase(),
      );
      const targetNode = targetMission?.nodes.find(
        (n) => n.id === partB || n.id.toLowerCase() === partB.toLowerCase(),
      );
      if (targetMission && targetNode) {
        resolvedMissionId = targetMission.id;
        resolvedNodeId = targetNode.id;
      }
    } else {
      const focusedMission = focusMissionId
        ? missions.find((m) => m.id === focusMissionId)
        : undefined;
      const inFocused = focusedMission?.nodes.find(
        (n) => n.id === partA || n.id.toLowerCase() === partA.toLowerCase(),
      );
      if (focusedMission && inFocused) {
        resolvedMissionId = focusedMission.id;
        resolvedNodeId = inFocused.id;
      } else {
        for (const m of missions) {
          const hit = m.nodes.find(
            (n) => n.id === partA || n.id.toLowerCase() === partA.toLowerCase(),
          );
          if (hit) {
            resolvedMissionId = m.id;
            resolvedNodeId = hit.id;
            break;
          }
        }
      }
    }

    if (resolvedMissionId && resolvedNodeId) {
      const dedupeKey = `${resolvedMissionId}/${resolvedNodeId}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        results.push({
          raw,
          mission_id: resolvedMissionId,
          node_id: resolvedNodeId,
        });
      }
    }
  }

  return results;
}

function detectActiveMentionTrigger(
  value: string,
  cursor: number,
): { start: number; end: number; query: string } | null {
  const before = value.slice(0, cursor);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const atIndex = before.lastIndexOf('@');
  if (atIndex < 0) return null;
  return {
    start: atIndex,
    end: cursor,
    query,
  };
}

export const MentionComposer: React.FC<MentionComposerProps> = ({
  missions,
  focusMission,
  focusNode,
  disabled = false,
  sending = false,
  compact = false,
  prefillRequest,
  onSend,
}) => {
  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dismissedTriggerPos, setDismissedTriggerPos] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Handle external prefill requests (e.g. LiveAttentionBar "交由总控" or starter prompts)
  useEffect(() => {
    if (!prefillRequest || !prefillRequest.text) return;
    setDraft(prefillRequest.text);
    const len = prefillRequest.text.length;
    setCursorPos(len);
    setDismissedTriggerPos(null);
    const el = textareaRef.current;
    if (el) {
      el.focus();
      window.requestAnimationFrame(() => {
        try {
          el.setSelectionRange(len, len);
        } catch {
          // Ignore selection errors on unmounted inputs
        }
      });
    }
  }, [prefillRequest?.nonce]);

  // Auto-resize textarea height
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, compact ? 52 : 60), 180);
    el.style.height = `${nextHeight}px`;
  }, [draft, compact]);

  const allCandidates = useMemo<MentionCandidate[]>(() => {
    const list: MentionCandidate[] = [];
    const focusMissionId = focusMission?.id ?? null;

    for (const m of missions) {
      const isFocusedMission = m.id === focusMissionId;
      for (const n of m.nodes) {
        list.push({
          key: `${m.id}/${n.id}`,
          missionId: m.id,
          missionName: m.name,
          node: n,
          displayName: nodeDisplayName(n),
          token: isFocusedMission ? `@${n.id}` : `@${m.id}/${n.id}`,
          isFocusedMission,
        });
      }
    }

    list.sort((a, b) => {
      if (a.isFocusedMission !== b.isFocusedMission) {
        return a.isFocusedMission ? -1 : 1;
      }
      if (focusNode && a.isFocusedMission) {
        if (a.node.id === focusNode.id) return -1;
        if (b.node.id === focusNode.id) return 1;
      }
      return a.key.localeCompare(b.key);
    });
    return list;
  }, [missions, focusMission?.id, focusNode?.id]);

  const activeTrigger = useMemo(() => {
    const trig = detectActiveMentionTrigger(draft, cursorPos);
    if (!trig) return null;
    if (dismissedTriggerPos !== null && dismissedTriggerPos === trig.start) {
      return null;
    }
    return trig;
  }, [draft, cursorPos, dismissedTriggerPos]);

  const filteredCandidates = useMemo(() => {
    if (!activeTrigger) return [];
    const q = activeTrigger.query.trim().toLowerCase();
    if (!q) return allCandidates.slice(0, 10);
    return allCandidates
      .filter(
        (c) =>
          c.node.id.toLowerCase().includes(q) ||
          c.displayName.toLowerCase().includes(q) ||
          c.missionId.toLowerCase().includes(q) ||
          c.missionName.toLowerCase().includes(q) ||
          `${c.missionId}/${c.node.id}`.toLowerCase().includes(q) ||
          (c.node.agent?.client ?? 'shell').toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [activeTrigger, allCandidates]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [activeTrigger?.query, activeTrigger?.start]);

  const insertCandidate = (candidate: MentionCandidate) => {
    if (!activeTrigger) return;
    const before = draft.slice(0, activeTrigger.start);
    const after = draft.slice(activeTrigger.end);
    const insertion = `${candidate.token} `;
    const nextValue = `${before}${insertion}${after.replace(/^\s+/, '')}`;
    const nextCursor = before.length + insertion.length;
    setDraft(nextValue);
    setCursorPos(nextCursor);
    setDismissedTriggerPos(null);

    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(nextCursor, nextCursor);
        } catch {
          // Ignore
        }
      }
    });
  };

  const handleTriggerAtButton = () => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(pos);
    const prefix = before.length > 0 && !/\s$/.test(before) ? ' @' : '@';
    const next = `${before}${prefix}${after}`;
    const nextPos = before.length + prefix.length;
    setDraft(next);
    setCursorPos(nextPos);
    setDismissedTriggerPos(null);
    window.requestAnimationFrame(() => {
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(nextPos, nextPos);
        } catch {
          // Ignore
        }
      }
    });
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || disabled || sending) return;
    const mentions = extractMentionsFromText(trimmed, missions, focusMission?.id ?? null);
    setDraft('');
    setCursorPos(0);
    setDismissedTriggerPos(null);
    await onSend({
      text: trimmed,
      mentions,
      focusMissionId: focusMission?.id ?? null,
      focusNodeId: focusNode?.id ?? null,
    });
  };

  const pickerOpen = Boolean(activeTrigger && filteredCandidates.length > 0);

  return (
    <div className="relative shrink-0 border-t border-hairline bg-surface p-2.5">
      {/* Floating @mention Autocomplete Menu */}
      {pickerOpen && (
        <div
          role="listbox"
          aria-label="选择要提及的节点"
          className="absolute inset-x-2.5 bottom-full z-30 mb-1.5 max-h-60 overflow-y-auto rounded-xl border border-strong bg-surface p-1 shadow-xl"
        >
          <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] text-muted">
            <span>选择节点（SuperAgent 将先静默读取上下文，按需下发指令）</span>
            <span className="font-mono-code">↑↓ · Enter</span>
          </div>
          {filteredCandidates.map((cand, idx) => {
            const active = idx === selectedIndex;
            const roleLabel = cand.node.agent ? cand.node.agent.client : 'terminal';
            return (
              <button
                key={cand.key}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertCandidate(cand);
                }}
                onMouseEnter={() => setSelectedIndex(idx)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                  active ? 'bg-elevated text-primary' : 'text-secondary hover:bg-rail'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <StatusDot status={cand.node.status} size="sm" />
                  <span className="truncate font-mono-code font-medium text-primary">
                    {cand.token}
                  </span>
                  {cand.displayName !== cand.node.id && (
                    <span className="truncate text-[11.5px] text-secondary">
                      {cand.displayName}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-muted">
                  <span className="rounded bg-rail px-1.5 py-0.5 font-mono-code">
                    {roleLabel}
                  </span>
                  <span className="max-w-[110px] truncate">{cand.missionName}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Composer Surface */}
      <div className="rounded-xl border border-strong bg-canvas transition-colors focus-within:border-accent">
        <textarea
          ref={textareaRef}
          rows={2}
          disabled={disabled}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setCursorPos(e.target.selectionStart ?? e.target.value.length);
            setDismissedTriggerPos(null);
          }}
          onSelect={(e) => {
            const target = e.currentTarget;
            setCursorPos(target.selectionStart ?? 0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;

            if (pickerOpen) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((prev) => (prev + 1) % filteredCandidates.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  prev <= 0 ? filteredCandidates.length - 1 : prev - 1,
                );
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                const chosen = filteredCandidates[selectedIndex];
                if (chosen) {
                  e.preventDefault();
                  insertCandidate(chosen);
                  return;
                }
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                if (activeTrigger) {
                  setDismissedTriggerPos(activeTrigger.start);
                }
                return;
              }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={
            focusMission
              ? `直接向 SuperAgent 提问、安排任务，或输入 @ 提及节点（当前焦点：${focusMission.name}）…`
              : '直接向 SuperAgent 提问、创建 Mission，或输入 @ 跨任务调度节点…'
          }
          className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-relaxed text-primary placeholder:text-muted focus:outline-none disabled:opacity-55"
        />

        {/* Bottom Context & Send Row */}
        <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              disabled={disabled || allCandidates.length === 0}
              onClick={handleTriggerAtButton}
              title={
                allCandidates.length > 0
                  ? '插入 @ 选择节点'
                  : '当前尚无节点可提及'
              }
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-hairline bg-rail px-1.5 text-[11px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-45 transition-colors cursor-pointer"
            >
              <AtSign className="h-3 w-3" />
              {!compact && <span>提及节点</span>}
            </button>

            {focusMission && (
              <span
                title={`当前 UI 焦点会自动作为轻量信封同步给 SuperAgent：mission=${focusMission.id}${
                  focusNode ? ` active_node=${focusNode.id}` : ''
                }`}
                className="inline-flex min-w-0 items-center gap-1 rounded-md bg-rail/80 px-2 py-0.5 text-[10.5px] text-muted"
              >
                <Target className="h-3 w-3 shrink-0 text-accent" />
                <span className="truncate font-mono-code">
                  {focusMission.name}
                  {focusNode ? ` / ${nodeDisplayName(focusNode)}` : ''}
                </span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!compact && (
              <span className="hidden sm:inline text-[10.5px] text-muted">
                Enter 发送
              </span>
            )}
            <button
              type="button"
              disabled={disabled || sending || !draft.trim()}
              onClick={() => void handleSubmit()}
              title="发送给 SuperAgent (Enter)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-accent hover:opacity-90 disabled:opacity-40 transition-opacity cursor-pointer"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowUp className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
