import React, { useEffect, useMemo, useState } from 'react';
import {
  FileCode2,
  MessageSquarePlus,
  Send,
  ExternalLink,
  ShieldCheck,
  Clock,
  Zap,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { DiffComment, Mission, nodeDisplayName } from '../types/muho';
import { shortHost, StatusDot } from './StatusBadge';

interface DiffReviewTabProps {
  mission: Mission;
  selectedNodeId: string;
  comments: DiffComment[];
  liveMode?: boolean;
  loading?: boolean;
  onRefreshDiff?: () => void;
  onSelectNode: (nodeId: string) => void;
  onAddDiffComment: (
    nodeId: string,
    filePath: string,
    side: 'old' | 'new',
    lineNumber: number,
    content: string,
    forceSteer: boolean
  ) => void;
  onJumpToNode: (nodeId: string) => void;
}

function renderHighlightedLine(text: string): React.ReactNode {
  if (!text.includes('\\draft{')) return text;
  const parts = text.split(/(\\draft\{[^}]*\}?)/g);
  return parts.map((part, idx) =>
    part.startsWith('\\draft{') ? (
      <span
        key={idx}
        className="rounded bg-amber-400/20 px-0.5 text-amber-200 ring-1 ring-amber-400/35"
      >
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const DiffReviewTab: React.FC<DiffReviewTabProps> = ({
  mission,
  selectedNodeId,
  comments,
  liveMode = false,
  loading = false,
  onRefreshDiff,
  onSelectNode,
  onAddDiffComment,
  onJumpToNode,
}) => {
  const diffableNodes = useMemo(
    () =>
      liveMode
        ? mission.nodes
        : mission.nodes.filter(
            (n) => n.diffs && (n.diffs.lastTurn.length > 0 || n.diffs.taskAll.length > 0)
          ),
    [liveMode, mission.nodes]
  );

  const activeNode =
    diffableNodes.find((n) => n.id === selectedNodeId) ?? diffableNodes[0] ?? null;

  const [scope, setScope] = useState<'lastTurn' | 'taskAll'>('lastTurn');
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);
  const [commentTarget, setCommentTarget] = useState<{
    filePath: string;
    side: 'old' | 'new';
    lineNumber: number;
  } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [forceSteer, setForceSteer] = useState(false);

  useEffect(() => {
    setSelectedFileIndex(0);
    setCommentTarget(null);
    setCommentDraft('');
    setForceSteer(false);
  }, [mission.id, selectedNodeId]);

  const files = activeNode?.diffs ? activeNode.diffs[scope] : [];
  const activeFile = files[selectedFileIndex] ?? files[0] ?? null;
  const targetIsBusy =
    activeNode?.status === 'working' || activeNode?.status === 'blocked';

  const handleSelectNode = (nodeId: string) => {
    onSelectNode(nodeId);
    setSelectedFileIndex(0);
    setCommentTarget(null);
    setCommentDraft('');
  };

  const submitComment = () => {
    if (!activeNode || !commentTarget || !commentDraft.trim()) return;
    onAddDiffComment(
      activeNode.id,
      commentTarget.filePath,
      commentTarget.side,
      commentTarget.lineNumber,
      commentDraft.trim(),
      forceSteer
    );
    setCommentDraft('');
    setCommentTarget(null);
    setForceSteer(false);
  };

  if (!activeNode) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas p-8 text-[13px] text-muted">
        暂无改动
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 bg-canvas">
      {/* Slim Left Node List */}
      <aside className="w-[216px] shrink-0 border-r border-hairline bg-surface flex flex-col min-h-0">
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          {diffableNodes.map((node) => {
            const isActive = node.id === activeNode.id;
            const fList = node.diffs?.[scope] ?? [];
            const adds = fList.reduce((s, f) => s + f.additions, 0);
            const dels = fList.reduce((s, f) => s + f.deletions, 0);

            return (
              <button
                key={node.id}
                onClick={() => handleSelectNode(node.id)}
                className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'border-accent bg-accent-soft'
                    : 'border-transparent hover:bg-elevated/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    title={
                      node.name && node.name !== node.id ? `${node.name} (${node.id})` : node.id
                    }
                    className="flex items-center gap-1.5 font-mono-code text-[12px] font-medium text-primary truncate"
                  >
                    <StatusDot status={node.status} size="sm" />
                    <span className="truncate">{nodeDisplayName(node)}</span>
                  </span>
                  {node.diffs === undefined ? (
                    <span className="font-mono-code text-[10px] text-muted shrink-0">—</span>
                  ) : (
                    <span className="font-mono-code text-[10px] shrink-0">
                      <span className="text-emerald-600 dark:text-emerald-400">+{adds}</span>{' '}
                      <span className="text-rose-600 dark:text-rose-400">-{dels}</span>
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between font-mono-code text-[10px] text-muted pl-3">
                  <span>{shortHost(node.hc.machine)}</span>
                  <span>{node.diffs === undefined ? '待扫描' : `${fList.length} files`}</span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Diff Pane */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Clean single 44px bar */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-hairline bg-surface px-4">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono-code text-[12.5px] font-semibold text-primary">
              {activeNode.id}
            </span>
            <span className="font-mono-code text-[11px] text-muted truncate">
              {activeNode.workspace.effectivePath ?? activeNode.workspace.path}
            </span>
            <span
              title="GIT_INDEX_FILE 隔离临时树快照（含未跟踪文件，已自动过滤 >5MB/*.pt/*.safetensors）"
              className="text-emerald-600 dark:text-emerald-400 shrink-0"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex rounded-lg border border-hairline bg-elevated p-0.5 text-[11px]">
              <button
                onClick={() => {
                  setScope('lastTurn');
                  setSelectedFileIndex(0);
                  setCommentTarget(null);
                  setCommentDraft('');
                }}
                className={`rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                  scope === 'lastTurn'
                    ? 'bg-surface text-primary shadow-2xs'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                Last Turn
              </button>
              <button
                onClick={() => {
                  setScope('taskAll');
                  setSelectedFileIndex(0);
                  setCommentTarget(null);
                  setCommentDraft('');
                }}
                className={`rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                  scope === 'taskAll'
                    ? 'bg-surface text-primary shadow-2xs'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                Task 全量
              </button>
            </div>

            {liveMode && onRefreshDiff && (
              <button
                type="button"
                onClick={onRefreshDiff}
                disabled={loading}
                title="重新扫描该节点工作区 Turn Diff"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            )}

            <button
              onClick={() => onJumpToNode(activeNode.id)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <ExternalLink className="h-3 w-3" />
              窗口
            </button>
          </div>
        </div>

        {/* Clean file tab strip */}
        <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto border-b border-hairline bg-elevated/30 px-4 py-1.5">
          {files.map((f, idx) => (
            <button
              key={f.path}
              onClick={() => {
                setSelectedFileIndex(idx);
                setCommentTarget(null);
                setCommentDraft('');
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono-code text-[11px] transition-colors cursor-pointer shrink-0 ${
                idx === selectedFileIndex
                  ? 'border-accent bg-surface text-primary shadow-2xs'
                  : 'border-transparent text-secondary hover:bg-surface/60 hover:text-primary'
              }`}
            >
              <FileCode2 className="h-3 w-3 text-muted" />
              <span>{f.path}</span>
              {(f.fileStatus === 'untracked' || f.fileStatus === 'added') && (
                <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] leading-none font-semibold text-emerald-700 dark:text-emerald-300">
                  NEW
                </span>
              )}
              <span className="text-[10px]">
                <span className="text-emerald-600 dark:text-emerald-400">+{f.additions}</span>{' '}
                <span className="text-rose-600 dark:text-rose-400">-{f.deletions}</span>
              </span>
            </button>
          ))}
        </div>

        {/* Unified Diff Viewer or Clean Empty State */}
        {!activeFile ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center gap-2.5">
            {loading ? (
              <>
                <RefreshCw className="h-5 w-5 animate-spin text-sky-500" />
                <div className="text-[12.5px] text-secondary">
                  正在采集 <code className="font-mono-code">{activeNode.id}</code> 的实时 Git Turn Diff…
                </div>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
                <div className="text-[13px] font-medium text-primary">
                  {scope === 'lastTurn' ? '本回合暂无改动' : '工作区暂无未提交改动'}
                </div>
                {liveMode && onRefreshDiff && (
                  <button
                    type="button"
                    onClick={onRefreshDiff}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[11.5px] text-primary hover:bg-elevated cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    重新扫描工作区
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto p-4">
            <div className="rounded-xl border border-hairline bg-terminal overflow-hidden">
              <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-3.5 py-2 text-[11px]">
                <span className="font-mono-code text-zinc-200 font-medium">
                  {activeFile.path}
                </span>
                <span className="text-zinc-500 truncate">{activeFile.summary}</span>
              </div>

              <div className="font-mono-code text-[12px] leading-[1.7] divide-y divide-white/[0.03]">
                {activeFile.lines.map((line, lineIdx) => {
                  const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new';
                  const effectiveLine =
                    side === 'old'
                      ? line.lineNumOld ?? lineIdx + 1
                      : line.lineNumNew ?? line.lineNumOld ?? lineIdx + 1;

                  const isCommenting =
                    line.type !== 'hunk' &&
                    commentTarget?.filePath === activeFile.path &&
                    commentTarget?.side === side &&
                    commentTarget?.lineNumber === effectiveLine;

                  const lineComments =
                    line.type === 'hunk'
                      ? []
                      : comments.filter(
                          (c) =>
                            c.missionId === mission.id &&
                            c.nodeId === activeNode.id &&
                            c.filePath === activeFile.path &&
                            c.side === side &&
                            c.lineNumber === effectiveLine
                        );

                  const rowClass =
                    line.type === 'hunk'
                      ? 'bg-sky-500/10 text-sky-300'
                      : line.type === 'add'
                      ? 'bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/18'
                      : line.type === 'del'
                      ? 'bg-rose-500/12 text-rose-200 hover:bg-rose-500/18'
                      : 'text-zinc-300 hover:bg-white/[0.04]';

                  const prefix =
                    line.type === 'add'
                      ? '+'
                      : line.type === 'del'
                      ? '-'
                      : line.type === 'hunk'
                      ? ''
                      : ' ';

                  return (
                    <React.Fragment key={`${side}-${lineIdx}`}>
                      <div
                        onClick={() => {
                          if (line.type === 'hunk') return;
                          setCommentTarget({
                            filePath: activeFile.path,
                            side,
                            lineNumber: effectiveLine,
                          });
                          setCommentDraft('');
                          setForceSteer(false);
                        }}
                        className={`group flex items-stretch ${rowClass} ${
                          line.type !== 'hunk' ? 'cursor-pointer' : ''
                        }`}
                      >
                        <div className="flex w-18 shrink-0 select-none border-r border-white/8 text-[10.5px] text-zinc-500">
                          <span className="w-9 px-1.5 text-right">{line.lineNumOld ?? ''}</span>
                          <span className="w-9 px-1.5 text-right">{line.lineNumNew ?? ''}</span>
                        </div>

                        <div className="flex w-6 shrink-0 items-center justify-center">
                          {line.type !== 'hunk' && (
                            <MessageSquarePlus className="h-3 w-3 text-sky-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                          )}
                        </div>

                        <div className="flex-1 whitespace-pre-wrap break-all pr-4 py-0.5">
                          <span
                            className={`inline-block w-4 select-none ${
                              line.type === 'add'
                                ? 'text-emerald-400'
                                : line.type === 'del'
                                ? 'text-rose-400'
                                : 'text-zinc-600'
                            }`}
                          >
                            {prefix}
                          </span>
                          {renderHighlightedLine(line.content)}
                        </div>
                      </div>

                      {lineComments.map((c) => (
                        <div
                          key={c.id}
                          className="border-y border-amber-500/25 bg-amber-950/35 px-5 py-2 text-[12px] font-sans"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-2">
                              <span className="font-mono-code text-amber-300">
                                {activeNode.id} · L{c.lineNumber}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-1.5 py-0.5 font-mono-code text-[9.5px] text-zinc-200">
                                {c.deliveryStatus === 'queued' ? (
                                  <>
                                    <Clock className="h-2.5 w-2.5" />
                                    queued
                                  </>
                                ) : c.deliveryStatus === 'steer' ? (
                                  <>
                                    <Zap className="h-2.5 w-2.5" />
                                    steer
                                  </>
                                ) : (
                                  'sent'
                                )}
                              </span>
                            </div>
                            <button
                              onClick={() => onJumpToNode(activeNode.id)}
                              className="text-sky-300 hover:underline cursor-pointer"
                            >
                              查看 hc 窗口 →
                            </button>
                          </div>
                          <div className="mt-1 text-zinc-100">{c.content}</div>
                        </div>
                      ))}

                      {isCommenting && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            submitComment();
                          }}
                          className="border-y border-sky-500/35 bg-zinc-900/95 px-5 py-2.5 font-sans space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono-code text-sky-300">
                              {activeFile.path}:{side === 'old' ? 'old-' : ''}L{effectiveLine} →{' '}
                              {activeNode.id}
                            </span>
                            <div className="flex items-center gap-3">
                              {targetIsBusy && (
                                <label className="inline-flex items-center gap-1 text-amber-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={forceSteer}
                                    onChange={(e) => setForceSteer(e.target.checked)}
                                    className="accent-amber-400"
                                  />
                                  紧急 Steer
                                </label>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setCommentTarget(null);
                                  setCommentDraft('');
                                }}
                                className="text-zinc-400 hover:text-zinc-200 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <input
                              autoFocus
                              value={commentDraft}
                              onChange={(e) => setCommentDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                  e.preventDefault();
                                  submitComment();
                                }
                              }}
                              placeholder="添加行级批注（⌘↵ 发送）…"
                              className="flex-1 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1.5 text-[12px] text-zinc-100 placeholder:text-zinc-500 focus:border-sky-400 focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={!commentDraft.trim()}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 hover:bg-sky-400 disabled:opacity-40 cursor-pointer"
                            >
                              <Send className="h-3 w-3" />
                              发送
                            </button>
                          </div>
                        </form>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
