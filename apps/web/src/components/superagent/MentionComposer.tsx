import { tr } from '../../i18n';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, AtSign, Layers, Loader2, Reply, X } from 'lucide-react';
import {
  Mission,
  MuhoNode,
  nodeDisplayName,
  botReplyPreview,
  SuperAgentEntry,
  SuperAgentMention,
} from '../../types/muho';
import { StatusDot } from '../StatusBadge';
import { isImeComposingKeyEvent } from '../../utils/ime';

export type MentionCandidate =
  | {
      kind: 'mission';
      key: string;
      missionId: string;
      missionName: string;
      nodeCount: number;
      workingCount: number;
      token: string;
      isFocusedMission: boolean;
    }
  | {
      kind: 'node';
      key: string;
      missionId: string;
      missionName: string;
      node: MuhoNode;
      displayName: string;
      token: string;
      isFocusedMission: boolean;
    };

interface DraftSnapshot {
  text: string;
  cursor: number;
}

export interface MentionComposerProps {
  replyTo?: SuperAgentEntry;
  onClearReply?: () => void;
  missions: Mission[];
  focusMission: Mission | null;
  focusNode: MuhoNode | null;
  disabled?: boolean;
  sending?: boolean;
  compact?: boolean;
  prefillRequest?: { text: string; nonce: number } | null;
  /**
   * Return `false` (or throw) if sending failed so the composer keeps the user's draft intact.
   */
  onSend: (params: {
    replyToId?: string | null;
    text: string;
    mentions: SuperAgentMention[];
    focusMissionId: string | null;
    focusNodeId: string | null;
  }) => Promise<boolean | void> | boolean | void;
}

export function extractMentionsFromText(
  text: string,
  missions: Mission[],
  focusMissionId: string | null,
): SuperAgentMention[] {
  const results: SuperAgentMention[] = [];
  const seen = new Set<string>();
  const regex =
    /(?:^|[\s，。！？、,.;:!?(\[（【])(@([A-Za-z0-9._-]+)(?:\/([A-Za-z0-9._-]+))?)(?=\s|$|[，。！？、,.;:!?)\]）】])/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1];
    const partA = match[2];
    const partB = match[3];
    if (!raw || !partA) continue;

    let resolvedKind: 'mission' | 'node' | null = null;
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
        resolvedKind = 'node';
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
      const missionHit = missions.find(
        (m) => m.id === partA || m.id.toLowerCase() === partA.toLowerCase(),
      );
      if (focusedMission && inFocused) {
        resolvedKind = 'node';
        resolvedMissionId = focusedMission.id;
        resolvedNodeId = inFocused.id;
      } else if (missionHit) {
        resolvedKind = 'mission';
        resolvedMissionId = missionHit.id;
        resolvedNodeId = null;
      } else {
        for (const m of missions) {
          const hit = m.nodes.find(
            (n) => n.id === partA || n.id.toLowerCase() === partA.toLowerCase(),
          );
          if (hit) {
            resolvedKind = 'node';
            resolvedMissionId = m.id;
            resolvedNodeId = hit.id;
            break;
          }
        }
      }
    }

    if (resolvedKind === 'node' && resolvedMissionId && resolvedNodeId) {
      const dedupeKey = `node:${resolvedMissionId}/${resolvedNodeId}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        results.push({
          raw,
          kind: 'node',
          mission_id: resolvedMissionId,
          node_id: resolvedNodeId,
        });
      }
    } else if (resolvedKind === 'mission' && resolvedMissionId) {
      const dedupeKey = `mission:${resolvedMissionId}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        results.push({
          raw,
          kind: 'mission',
          mission_id: resolvedMissionId,
          node_id: null,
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
  const match = /(?:^|[\s，。！？、,.;:!?(\[（【])@([^\s@]*)$/.exec(before);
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

const MAX_HISTORY_ITEMS = 40;
const DRAFT_STORAGE_KEY = 'muho_superagent_draft_v1';

interface CachedComposerState {
  draft: string;
  cursorPos: number;
  undoStack: DraftSnapshot[];
  redoStack: DraftSnapshot[];
  sentHistory: string[];
  lastRecordedText: string;
}

const composerCache: CachedComposerState = {
  draft: '',
  cursorPos: 0,
  undoStack: [],
  redoStack: [],
  sentHistory: [],
  lastRecordedText: '',
};

function readPersistedDraft(): { draft: string; cursorPos: number } {
  if (typeof window === 'undefined') {
    return { draft: '', cursorPos: 0 };
  }
  if (composerCache.draft) {
    return {
      draft: composerCache.draft,
      cursorPos: Math.min(composerCache.cursorPos, composerCache.draft.length),
    };
  }
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (raw) {
      composerCache.draft = raw;
      composerCache.cursorPos = raw.length;
      return { draft: raw, cursorPos: raw.length };
    }
  } catch {
    // Ignore storage errors (private mode / quota)
  }
  return { draft: '', cursorPos: 0 };
}

function writePersistedDraft(draft: string, cursorPos: number): void {
  if (typeof window === 'undefined') return;
  composerCache.draft = draft;
  composerCache.cursorPos = Math.max(0, Math.min(cursorPos, draft.length));
  try {
    if (draft.length > 0) {
      window.sessionStorage.setItem(DRAFT_STORAGE_KEY, draft);
    } else {
      window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export const MentionComposer: React.FC<MentionComposerProps> = ({
  replyTo,
  onClearReply,
  missions,
  focusMission,
  focusNode,
  disabled = false,
  sending = false,
  compact = false,
  prefillRequest,
  onSend,
}) => {
  const initialRef = useRef<{ draft: string; cursorPos: number } | null>(null);
  if (!initialRef.current) {
    initialRef.current = readPersistedDraft();
  }
  const [draft, setDraft] = useState<string>(() => initialRef.current?.draft ?? '');
  const [cursorPos, setCursorPos] = useState<number>(() => initialRef.current?.cursorPos ?? 0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dismissedTriggerPos, setDismissedTriggerPos] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (replyTo) textareaRef.current?.focus();
  }, [replyTo?.id]);

  // Bullet-proof CJK IME tracking (guards macOS WKWebView/Safari where compositionend
  // can fire before keydown(Enter) with isComposing === false).
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  // Explicit Undo/Redo & Sent-Message History stacks backed by module cache so both
  // programmatic edits and view switches NEVER destroy Cmd+Z or ↑/↓ history!
  const undoStackRef = useRef<DraftSnapshot[]>(
    typeof window !== 'undefined' ? composerCache.undoStack : [],
  );
  const redoStackRef = useRef<DraftSnapshot[]>(
    typeof window !== 'undefined' ? composerCache.redoStack : [],
  );
  const lastRecordedTextRef = useRef<string>(
    typeof window !== 'undefined' ? composerCache.lastRecordedText : '',
  );
  const lastEditAtRef = useRef<number>(0);
  const sentHistoryRef = useRef<string[]>(
    typeof window !== 'undefined' ? composerCache.sentHistory : [],
  );
  const historyNavIdxRef = useRef<number>(-1);

  useEffect(() => {
    writePersistedDraft(draft, cursorPos);
  }, [draft, cursorPos]);

  useEffect(() => {
    return () => {
      if (typeof window === 'undefined') return;
      composerCache.undoStack = undoStackRef.current;
      composerCache.redoStack = redoStackRef.current;
      composerCache.sentHistory = sentHistoryRef.current;
      composerCache.lastRecordedText = lastRecordedTextRef.current;
    };
  }, []);

  const pushUndoSnapshot = (snap: DraftSnapshot, force = false) => {
    if (!force && snap.text === lastRecordedTextRef.current) return;
    const stack = undoStackRef.current;
    const top = stack[stack.length - 1];
    if (top && top.text === snap.text) return;
    stack.push(snap);
    if (stack.length > MAX_HISTORY_ITEMS) {
      stack.shift();
    }
    lastRecordedTextRef.current = snap.text;
  };

  const focusAndPlaceCursor = (pos: number) => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        try {
          el.setSelectionRange(pos, pos);
        } catch {
          // Ignore selection errors on unmounted inputs
        }
      });
    }
  };

  // Handle external prefill requests (e.g. LiveAttentionBar or starter prompts)
  useEffect(() => {
    if (!prefillRequest || !prefillRequest.text) return;
    pushUndoSnapshot({ text: draft, cursor: cursorPos }, true);
    redoStackRef.current = [];
    setDraft(prefillRequest.text);
    const len = prefillRequest.text.length;
    setCursorPos(len);
    setDismissedTriggerPos(null);
    historyNavIdxRef.current = -1;
    focusAndPlaceCursor(len);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillRequest?.nonce]);

  // Auto-resize textarea height cleanly inside the floating pill
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 24), 160);
    el.style.height = `${nextHeight}px`;
  }, [draft]);

  const { missionCandidates, nodeCandidates } = useMemo(() => {
    const mList: Array<Extract<MentionCandidate, { kind: 'mission' }>> = [];
    const nList: Array<Extract<MentionCandidate, { kind: 'node' }>> = [];
    const focusMissionId = focusMission?.id ?? null;

    for (const m of missions) {
      const isFocusedMission = m.id === focusMissionId;
      let workingCount = 0;
      for (const n of m.nodes) {
        if (n.status === 'working') workingCount += 1;
        nList.push({
          kind: 'node',
          key: `node:${m.id}/${n.id}`,
          missionId: m.id,
          missionName: m.name,
          node: n,
          displayName: nodeDisplayName(n),
          token: isFocusedMission ? `@${n.id}` : `@${m.id}/${n.id}`,
          isFocusedMission,
        });
      }
      mList.push({
        kind: 'mission',
        key: `mission:${m.id}`,
        missionId: m.id,
        missionName: m.name,
        nodeCount: m.nodes.length,
        workingCount,
        token: `@${m.id}`,
        isFocusedMission,
      });
    }

    mList.sort((a, b) => {
      if (a.isFocusedMission !== b.isFocusedMission) {
        return a.isFocusedMission ? -1 : 1;
      }
      return a.missionName.localeCompare(b.missionName);
    });

    nList.sort((a, b) => {
      if (a.isFocusedMission !== b.isFocusedMission) {
        return a.isFocusedMission ? -1 : 1;
      }
      if (focusNode && a.isFocusedMission) {
        if (a.node.id === focusNode.id) return -1;
        if (b.node.id === focusNode.id) return 1;
      }
      return a.key.localeCompare(b.key);
    });

    return { missionCandidates: mList, nodeCandidates: nList };
  }, [missions, focusMission?.id, focusNode?.id]);

  const totalCandidatesCount = missionCandidates.length + nodeCandidates.length;

  const activeTrigger = useMemo(() => {
    const trig = detectActiveMentionTrigger(draft, cursorPos);
    if (!trig) return null;
    if (dismissedTriggerPos !== null && dismissedTriggerPos === trig.start) {
      return null;
    }
    return trig;
  }, [draft, cursorPos, dismissedTriggerPos]);

  const filteredCandidates = useMemo<MentionCandidate[]>(() => {
    if (!activeTrigger) return [];
    const q = activeTrigger.query.trim().toLowerCase();
    if (!q) {
      return [
        ...missionCandidates.slice(0, 5),
        ...nodeCandidates.slice(0, 8),
      ];
    }
    const matchedMissions = missionCandidates
      .filter(
        (c) =>
          c.missionId.toLowerCase().includes(q) ||
          c.missionName.toLowerCase().includes(q),
      )
      .slice(0, 5);
    const matchedNodes = nodeCandidates
      .filter(
        (c) =>
          c.node.id.toLowerCase().includes(q) ||
          c.displayName.toLowerCase().includes(q) ||
          c.missionId.toLowerCase().includes(q) ||
          c.missionName.toLowerCase().includes(q) ||
          `${c.missionId}/${c.node.id}`.toLowerCase().includes(q) ||
          (c.node.agent?.client ?? 'shell').toLowerCase().includes(q),
      )
      .slice(0, 8);
    return [...matchedMissions, ...matchedNodes];
  }, [activeTrigger, missionCandidates, nodeCandidates]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [activeTrigger?.query, activeTrigger?.start]);

  const insertCandidate = (candidate: MentionCandidate) => {
    if (!activeTrigger) return;
    pushUndoSnapshot({ text: draft, cursor: cursorPos }, true);
    redoStackRef.current = [];
    const before = draft.slice(0, activeTrigger.start);
    const after = draft.slice(activeTrigger.end);
    const insertion = `${candidate.token} `;
    const nextValue = `${before}${insertion}${after.replace(/^\s+/, '')}`;
    const nextCursor = before.length + insertion.length;
    setDraft(nextValue);
    setCursorPos(nextCursor);
    setDismissedTriggerPos(null);
    focusAndPlaceCursor(nextCursor);
  };

  const handleTriggerAtButton = () => {
    pushUndoSnapshot({ text: draft, cursor: cursorPos }, true);
    redoStackRef.current = [];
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
    focusAndPlaceCursor(nextPos);
  };

  const handleSubmit = async () => {
    const rawDraft = draft;
    const trimmed = rawDraft.trim();
    if (!trimmed || disabled || sending) return;

    const sentHist = sentHistoryRef.current;
    if (sentHist[sentHist.length - 1] !== rawDraft) {
      sentHist.push(rawDraft);
      if (sentHist.length > MAX_HISTORY_ITEMS) {
        sentHist.shift();
      }
    }
    historyNavIdxRef.current = -1;

    const mentions = extractMentionsFromText(trimmed, missions, focusMission?.id ?? null);
    try {
      const ok = await onSend({
        text: trimmed,
        replyToId: replyTo?.id,
        mentions,
        focusMissionId: focusMission?.id ?? null,
        focusNodeId: focusNode?.id ?? null,
      });
      if (ok === false) {
        focusAndPlaceCursor(rawDraft.length);
        return;
      }
      pushUndoSnapshot({ text: rawDraft, cursor: rawDraft.length }, true);
      redoStackRef.current = [];
      setDraft('');
      setCursorPos(0);
      setDismissedTriggerPos(null);
      writePersistedDraft('', 0);
    } catch {
      focusAndPlaceCursor(rawDraft.length);
    }
  };

  const pickerOpen = Boolean(activeTrigger && filteredCandidates.length > 0);
  const canSend = !disabled && !sending && draft.trim().length > 0;
  const placeholder = focusMission
    ? tr('给 Muho Bot 发消息…（当前：{0}）', focusMission.name)
    : tr('给 Muho Bot 发消息…');

  return (
    <div
      className={`relative shrink-0 bg-canvas ${
        compact ? 'px-3 pb-3 pt-1.5' : 'px-4 sm:px-6 pb-4 pt-2'
      }`}
    >
      <div className={`relative mx-auto ${compact ? 'max-w-full' : 'max-w-3xl'}`}>
        {/* Floating @mention Autocomplete Menu */}
        {pickerOpen && (
          <div
            role="listbox"
            aria-label={tr('选择要提及的 Mission 或节点')}
            className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-hairline bg-surface p-1.5 shadow-[0_8px_30px_rgba(0,0,0,0.08)]"
          >
            <div className="flex items-center justify-between px-3 py-1 text-[11px] text-muted">
              <span>{tr('提及 Mission 或节点')}</span>
              <span className="font-mono-code">↑↓ · Enter</span>
            </div>
            {filteredCandidates.map((cand, idx) => {
              const active = idx === selectedIndex;
              const prev = idx > 0 ? filteredCandidates[idx - 1] : null;
              const showGroupHeader =
                (idx === 0 || (prev && prev.kind !== cand.kind)) &&
                filteredCandidates.some((c) => c.kind !== cand.kind);

              if (cand.kind === 'mission') {
                return (
                  <React.Fragment key={cand.key}>
                    {showGroupHeader && (
                      <div className="px-3 pb-0.5 pt-1 text-[10.5px] font-medium uppercase tracking-wider text-muted/80">
                        Mission
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        insertCandidate(cand);
                      }}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                        active ? 'bg-elevated text-primary' : 'text-secondary hover:bg-rail'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Layers className="h-3.5 w-3.5 shrink-0 text-violet-500 dark:text-violet-400" />
                        <span className="truncate font-mono-code font-medium text-violet-600 dark:text-violet-400">
                          {cand.token}
                        </span>
                        {cand.missionName !== cand.missionId && (
                          <span className="truncate text-[12px] text-secondary">
                            {cand.missionName}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted">
                        <span className="rounded-full bg-violet-500/10 px-2 py-0.5 font-mono-code text-violet-700 dark:text-violet-300">
                          Mission
                        </span>
                        <span>{cand.nodeCount} {tr('节点')}</span>
                      </div>
                    </button>
                  </React.Fragment>
                );
              }

              const roleLabel = cand.node.agent ? cand.node.agent.client : 'terminal';
              return (
                <React.Fragment key={cand.key}>
                  {showGroupHeader && (
                    <div className="mt-1 border-t border-hairline/70 px-3 pb-0.5 pt-1.5 text-[10.5px] font-medium uppercase tracking-wider text-muted/80">
                      {tr('节点')}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertCandidate(cand);
                    }}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      active ? 'bg-elevated text-primary' : 'text-secondary hover:bg-rail'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusDot status={cand.node.status} size="sm" />
                      <span className="truncate font-mono-code font-medium text-sky-600 dark:text-sky-400">
                        {cand.token}
                      </span>
                      {cand.displayName !== cand.node.id && (
                        <span className="truncate text-[12px] text-secondary">
                          {cand.displayName}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted">
                      <span className="rounded-full bg-rail px-2 py-0.5 font-mono-code">
                        {roleLabel}
                      </span>
                      <span className="max-w-[110px] truncate">{cand.missionName}</span>
                    </div>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {replyTo && (
          <div className="mx-2 mb-1.5 flex items-center gap-2 rounded-xl bg-elevated px-3 py-1 text-xs text-secondary">
            <Reply className="h-3.5 w-3.5 shrink-0" />
            <span role="status" className="min-w-0 flex-1 truncate">
              {botReplyPreview(replyTo)}
            </span>
            <button
              type="button"
              title={tr('取消引用')}
              disabled={sending}
              onClick={() => {
                onClearReply?.();
                textareaRef.current?.focus();
              }}
              className="rounded-full p-1.5 hover:bg-surface hover:text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div
          className={`flex items-end gap-2 border border-hairline bg-surface px-2 py-1.5 shadow-[0_2px_12px_rgba(0,0,0,0.04)] transition-colors focus-within:border-strong ${
            draft.includes('\n') ? 'rounded-[24px]' : 'rounded-[28px]'
          }`}
        >
          <button
            type="button"
            disabled={disabled || sending || totalCandidatesCount === 0}
            onClick={handleTriggerAtButton}
            title={
              focusMission
                ? tr('插入 @ 提及 Mission 或节点（当前焦点：{0}{1}）', focusMission.name, focusNode ? ` / ${nodeDisplayName(focusNode)}` : '')
                : totalCandidatesCount > 0
                  ? tr('插入 @ 选择 Mission 或节点')
                  : tr('当前尚无 Mission 或节点可提及')
            }
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-secondary hover:bg-elevated hover:text-primary disabled:opacity-35 transition-colors cursor-pointer"
          >
            <AtSign className="h-4 w-4" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            disabled={disabled}
            readOnly={sending}
            value={draft}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
              lastCompositionEndAtRef.current = Date.now();
            }}
            onChange={(e) => {
              const nextVal = e.target.value;
              const nextCur = e.target.selectionStart ?? nextVal.length;
              const now = Date.now();
              if (
                now - lastEditAtRef.current > 450 ||
                Math.abs(nextVal.length - draft.length) > 1 ||
                /\s$/.test(draft)
              ) {
                pushUndoSnapshot({ text: draft, cursor: cursorPos });
              }
              lastEditAtRef.current = now;
              redoStackRef.current = [];
              historyNavIdxRef.current = -1;
              setDraft(nextVal);
              setCursorPos(nextCur);
              setDismissedTriggerPos(null);
            }}
            onSelect={(e) => {
              const target = e.currentTarget;
              setCursorPos(target.selectionStart ?? 0);
            }}
            onKeyDown={(e) => {
              // Never send or select mentions while confirming CJK IME input
              if (
                isImeComposingKeyEvent(e, {
                  isComposing: isComposingRef.current,
                  lastCompositionEndAt: lastCompositionEndAtRef.current,
                })
              ) {
                return;
              }

              // Managed Undo / Redo (`Cmd+Z` / `Cmd+Shift+Z` / `Ctrl+Y`)
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
                if (e.shiftKey) {
                  const redoSnap = redoStackRef.current.pop();
                  if (redoSnap) {
                    e.preventDefault();
                    pushUndoSnapshot({ text: draft, cursor: cursorPos }, true);
                    setDraft(redoSnap.text);
                    setCursorPos(redoSnap.cursor);
                    setDismissedTriggerPos(null);
                    focusAndPlaceCursor(redoSnap.cursor);
                  }
                  return;
                }
                const undoSnap = undoStackRef.current.pop();
                if (undoSnap) {
                  e.preventDefault();
                  redoStackRef.current.push({ text: draft, cursor: cursorPos });
                  lastRecordedTextRef.current = undoSnap.text;
                  setDraft(undoSnap.text);
                  setCursorPos(undoSnap.cursor);
                  setDismissedTriggerPos(null);
                  focusAndPlaceCursor(undoSnap.cursor);
                  return;
                }
              }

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

              if (e.key === 'Escape' && replyTo && !sending) {
                e.preventDefault();
                e.stopPropagation();
                onClearReply?.();
                return;
              }

              // Up/Down arrow history recall when composer is empty or already browsing history
              if (
                !pickerOpen &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                sentHistoryRef.current.length > 0
              ) {
                if (e.key === 'ArrowUp' && (draft === '' || historyNavIdxRef.current >= 0)) {
                  const hist = sentHistoryRef.current;
                  const nextIdx =
                    historyNavIdxRef.current < 0
                      ? hist.length - 1
                      : Math.max(0, historyNavIdxRef.current - 1);
                  const recalled = hist[nextIdx];
                  if (
                    recalled !== undefined &&
                    (draft === '' || cursorPos === 0 || historyNavIdxRef.current >= 0)
                  ) {
                    e.preventDefault();
                    if (draft !== '') {
                      pushUndoSnapshot({ text: draft, cursor: cursorPos }, true);
                    }
                    historyNavIdxRef.current = nextIdx;
                    setDraft(recalled);
                    setCursorPos(recalled.length);
                    focusAndPlaceCursor(recalled.length);
                    return;
                  }
                } else if (e.key === 'ArrowDown' && historyNavIdxRef.current >= 0) {
                  const hist = sentHistoryRef.current;
                  const nextIdx = historyNavIdxRef.current + 1;
                  e.preventDefault();
                  if (nextIdx >= hist.length) {
                    historyNavIdxRef.current = -1;
                    setDraft('');
                    setCursorPos(0);
                  } else {
                    const recalled = hist[nextIdx] ?? '';
                    historyNavIdxRef.current = nextIdx;
                    setDraft(recalled);
                    setCursorPos(recalled.length);
                    focusAndPlaceCursor(recalled.length);
                  }
                  return;
                }
              }

              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={placeholder}
            className={`min-h-[24px] flex-1 resize-none bg-transparent py-1 text-[14px] leading-6 text-primary placeholder:text-muted focus:outline-none disabled:opacity-55 ${
              sending ? 'opacity-70' : ''
            }`}
          />

          <button
            type="button"
            disabled={!canSend}
            onClick={() => void handleSubmit()}
            title={tr('发送给 Muho Bot (Enter · Shift+Enter 换行)')}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
              canSend
                ? 'bg-accent hover:opacity-90 cursor-pointer'
                : 'bg-zinc-200 text-zinc-400 dark:bg-zinc-700 dark:text-zinc-500 cursor-default'
            }`}
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowUp className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
