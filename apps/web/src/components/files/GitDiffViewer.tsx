import { tr } from '../../i18n';
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  FileCode2,
  MessageSquarePlus,
  Send,
  Zap,
} from 'lucide-react';
import { parseUnifiedDiffPatchLines } from '../../api/daemonClient';
import {
  DiffComment,
  GitChangeStatus,
  GitFileDiffResponse,
  MuhoNode,
  nodeDisplayName,
} from '../../types/muho';

export interface GitDiffViewerProps {
  missionId: string;
  diffData: GitFileDiffResponse | null;
  loading: boolean;
  error: string | null;
  softWrap: boolean;
  /** Nodes sharing this repository that can receive line-level Review Comments. */
  targetNodes: MuhoNode[];
  defaultTargetNodeId: string;
  comments: DiffComment[];
  onAddDiffComment?: (
    nodeId: string,
    filePath: string,
    side: 'old' | 'new',
    lineNumber: number,
    content: string,
    forceSteer: boolean,
  ) => void;
  onJumpToNode: (nodeId: string) => void;
  onRetry?: () => void;
}

export function gitStatusBadgeMeta(status: GitChangeStatus): {
  short: string;
  label: string;
  cls: string;
} {
  switch (status) {
    case 'added':
      return {
        short: 'A',
        label: tr('新增'),
        cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      };
    case 'untracked':
      return {
        short: '?',
        label: tr('未跟踪'),
        cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      };
    case 'deleted':
      return {
        short: 'D',
        label: tr('已删除'),
        cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
      };
    case 'renamed':
      return {
        short: 'R',
        label: tr('重命名'),
        cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      };
    case 'conflicted':
      return {
        short: 'U',
        label: tr('冲突'),
        cls: 'bg-amber-500/20 text-amber-800 dark:text-amber-300',
      };
    case 'modified':
    default:
      return {
        short: 'M',
        label: tr('修改'),
        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
  }
}

export const GitDiffViewer: React.FC<GitDiffViewerProps> = ({
  missionId,
  diffData,
  loading,
  error,
  softWrap,
  targetNodes,
  defaultTargetNodeId,
  comments,
  onAddDiffComment,
  onJumpToNode,
  onRetry,
}) => {
  const [commentTarget, setCommentTarget] = useState<{
    filePath: string;
    side: 'old' | 'new';
    lineNumber: number;
  } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [forceSteer, setForceSteer] = useState(false);
  const [selectedTargetNodeId, setSelectedTargetNodeId] = useState(defaultTargetNodeId);

  useEffect(() => {
    setSelectedTargetNodeId((cur) =>
      targetNodes.some((n) => n.id === cur)
        ? cur
        : targetNodes.find((n) => n.id === defaultTargetNodeId)?.id ??
          targetNodes[0]?.id ??
          defaultTargetNodeId,
    );
  }, [defaultTargetNodeId, targetNodes]);

  useEffect(() => {
    setCommentTarget(null);
    setCommentDraft('');
    setForceSteer(false);
  }, [diffData?.path, diffData?.mode, diffData?.sha]);

  const lines = useMemo(
    () => (diffData?.diff ? parseUnifiedDiffPatchLines(diffData.diff) : []),
    [diffData?.diff],
  );

  const activeTargetNode =
    targetNodes.find((n) => n.id === selectedTargetNodeId) ?? targetNodes[0] ?? null;
  const targetIsBusy =
    activeTargetNode?.status === 'working' || activeTargetNode?.status === 'blocked';
  const canComment = Boolean(onAddDiffComment && activeTargetNode);

  const submitComment = () => {
    if (!onAddDiffComment || !activeTargetNode || !commentTarget || !commentDraft.trim()) return;
    onAddDiffComment(
      activeTargetNode.id,
      commentTarget.filePath,
      commentTarget.side,
      commentTarget.lineNumber,
      commentDraft.trim(),
      forceSteer,
    );
    setCommentDraft('');
    setCommentTarget(null);
    setForceSteer(false);
  };

  if (loading && !diffData) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-muted">
        {tr('正在加载 Git Diff…')}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-6 text-center shadow-2xs">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/10 text-rose-500">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="mt-3 text-[14px] font-semibold text-primary">{tr('加载 Diff 失败')}</div>
          <p className="mt-1.5 text-[12.5px] text-secondary break-words">{error}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-subtle cursor-pointer"
            >
              {tr('重试')}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!diffData) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-[13px] text-muted">
        {tr('在左侧选择变更文件或提交记录查看 Diff')}
      </div>
    );
  }

  if (diffData.binary) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-6 text-center shadow-2xs">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-elevated text-muted">
            <FileCode2 className="h-5 w-5" />
          </div>
          <div className="mt-3 text-[14px] font-semibold text-primary">{tr('二进制文件变更')}</div>
          <p className="mt-1 text-[12.5px] text-secondary font-mono-code break-all">
            {diffData.path}
          </p>
        </div>
      </div>
    );
  }

  if (lines.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div>
          <div className="text-[13.5px] font-medium text-primary">{tr('无文本行差异')}</div>
          <p className="mt-1 text-[12px] text-muted">
            {tr('可能是文件权限变更、空文件新增，或工作区已与 HEAD 一致。')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-auto bg-canvas">
      {diffData.truncated && (
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-[11.5px] text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{tr('Diff 超过 512 KiB 预览上限，已截断尾部内容。')}</span>
        </div>
      )}

      <div className="min-w-full py-2 font-mono-code text-[12px] leading-[1.65]">
        {lines.map((line, lineIdx) => {
          const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new';
          const effectiveLine =
            side === 'old'
              ? line.lineNumOld ?? lineIdx + 1
              : line.lineNumNew ?? line.lineNumOld ?? lineIdx + 1;

          const isCommenting =
            canComment &&
            line.type !== 'hunk' &&
            commentTarget?.filePath === diffData.path &&
            commentTarget?.side === side &&
            commentTarget?.lineNumber === effectiveLine;

          const lineComments =
            line.type === 'hunk'
              ? []
              : comments.filter(
                  (c) =>
                    c.missionId === missionId &&
                    c.filePath === diffData.path &&
                    c.side === side &&
                    c.lineNumber === effectiveLine,
                );

          const rowClass =
            line.type === 'hunk'
              ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-y border-sky-500/15'
              : line.type === 'add'
                ? 'bg-emerald-500/12 text-primary hover:bg-emerald-500/18'
                : line.type === 'del'
                  ? 'bg-rose-500/12 text-primary hover:bg-rose-500/18'
                  : 'text-secondary hover:bg-elevated/45';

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
                  if (!canComment || line.type === 'hunk') return;
                  setCommentTarget({
                    filePath: diffData.path,
                    side,
                    lineNumber: effectiveLine,
                  });
                  setCommentDraft('');
                  setForceSteer(false);
                }}
                className={`group flex items-stretch ${rowClass} ${
                  canComment && line.type !== 'hunk' ? 'cursor-pointer' : ''
                }`}
              >
                <div className="flex w-[76px] shrink-0 select-none border-r border-hairline text-[10.5px] text-muted/80">
                  <span className="w-[38px] px-1.5 text-right tabular-nums">
                    {line.lineNumOld ?? ''}
                  </span>
                  <span className="w-[38px] px-1.5 text-right tabular-nums">
                    {line.lineNumNew ?? ''}
                  </span>
                </div>

                <div className="flex w-6 shrink-0 items-center justify-center">
                  {canComment && line.type !== 'hunk' && (
                    <MessageSquarePlus className="h-3 w-3 text-accent opacity-0 group-hover:opacity-100 transition-opacity" />
                  )}
                </div>

                <div
                  className={`flex-1 min-w-0 pr-4 py-0.5 ${
                    softWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                  }`}
                >
                  {line.type !== 'hunk' && (
                    <span
                      className={`inline-block w-4 select-none font-semibold ${
                        line.type === 'add'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : line.type === 'del'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-muted/50'
                      }`}
                    >
                      {prefix}
                    </span>
                  )}
                  {line.content}
                </div>
              </div>

              {lineComments.map((c) => (
                <div
                  key={c.id}
                  className="border-y border-amber-500/25 bg-amber-500/10 px-5 py-2 text-[12px] font-sans"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-code font-medium text-amber-800 dark:text-amber-300">
                        {c.nodeId} · L{c.lineNumber}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-surface border border-hairline px-1.5 py-0.5 font-mono-code text-[9.5px] text-secondary">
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
                      type="button"
                      onClick={() => onJumpToNode(c.nodeId)}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      {tr('查看终端 →')}
                    </button>
                  </div>
                  <div className="mt-1 text-primary">{c.content}</div>
                </div>
              ))}

              {isCommenting && activeTargetNode && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitComment();
                  }}
                  className="border-y border-accent/35 bg-surface px-5 py-2.5 font-sans space-y-2 shadow-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono-code text-accent truncate">
                        {diffData.path}:{side === 'old' ? 'old-' : ''}L{effectiveLine}
                      </span>
                      <span className="text-muted">→</span>
                      {targetNodes.length > 1 ? (
                        <select
                          value={activeTargetNode.id}
                          onChange={(e) => setSelectedTargetNodeId(e.target.value)}
                          className="rounded border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[11px] text-primary focus:outline-none"
                        >
                          {targetNodes.map((n) => (
                            <option key={n.id} value={n.id}>
                              {nodeDisplayName(n)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono-code text-primary">
                          {nodeDisplayName(activeTargetNode)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      {targetIsBusy && (
                        <label className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={forceSteer}
                            onChange={(e) => setForceSteer(e.target.checked)}
                            className="accent-amber-500"
                          />
                          {tr('紧急 Steer')}
                        </label>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setCommentTarget(null);
                          setCommentDraft('');
                        }}
                        className="text-muted hover:text-primary cursor-pointer"
                      >
                        {tr('取消')}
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
                      placeholder={tr('发送行级批注给 {0}（⌘↵ 发送）…', nodeDisplayName(activeTargetNode))}
                      className="flex-1 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!commentDraft.trim()}
                      className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-semibold hover:opacity-90 disabled:opacity-40 cursor-pointer"
                    >
                      <Send className="h-3 w-3" />
                      {tr('发送')}
                    </button>
                  </div>
                </form>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

export default GitDiffViewer;
