import React from 'react';
import { X, FileJson, RefreshCw } from 'lucide-react';
import { MuhoNode } from '../types/muho';

interface SessionMirrorDrawerProps {
  missionId: string;
  node: MuhoNode;
  liveMode?: boolean;
  loading?: boolean;
  onRefresh?: () => void;
  onClose: () => void;
}

export const SessionMirrorDrawer: React.FC<SessionMirrorDrawerProps> = ({
  missionId,
  node,
  liveMode = false,
  loading = false,
  onRefresh,
  onClose,
}) => {
  const sessionId = node.agent?.sessionId ?? 'none';
  const latestLine =
    node.sessionMirror.length > 0
      ? node.sessionMirror[node.sessionMirror.length - 1].lineOffset
      : 0;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-strong bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <FileJson className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              <span className="font-mono-code text-[13px] font-semibold text-primary">
                sessions/{sessionId}.jsonl
              </span>
            </div>
            <p className="text-[11.5px] text-secondary mt-0.5">
              基于 <code className="font-mono-code">hc 0.1.23</code> 1-based{' '}
              <code className="font-mono-code">line_offset</code> 行级增量镜像 · 其他节点可调{' '}
              <code className="font-mono-code">muho session read</code> 反查轨迹
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {liveMode && onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                title="拉取最新 line_offset 增量镜像"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between border-b border-hairline bg-elevated/40 px-5 py-2 text-[11px] font-mono-code text-secondary">
          <span className="truncate">
            .muho/missions/{missionId}/sessions/{sessionId}.jsonl
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 shrink-0 ml-2">
            <RefreshCw className="h-3 w-3" />
            line_offset={latestLine} 同步
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-canvas">
          {loading && node.sessionMirror.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-hairline bg-surface p-8 text-center gap-2 text-[12.5px] text-secondary">
              <RefreshCw className="h-5 w-5 animate-spin text-violet-500" />
              <span>正在同步 sessions/*.jsonl 增量镜像…</span>
            </div>
          ) : node.sessionMirror.length === 0 ? (
            <div className="rounded-xl border border-hairline bg-surface p-6 text-center text-[12.5px] text-secondary">
              当前节点尚无增量会话镜像记录。
            </div>
          ) : (
            node.sessionMirror.map((ev, i) => (
              <div
                key={`${ev.lineOffset}-${i}`}
                className="rounded-xl border border-hairline bg-surface p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between text-[11px] font-mono-code">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-violet-700 dark:text-violet-300">
                      {ev.type}
                    </span>
                    <span className="text-muted">line_offset: L{ev.lineOffset}</span>
                  </div>
                  <span className="text-muted">{ev.timestamp}</span>
                </div>
                <div className="text-[12.5px] text-primary font-medium">{ev.summary}</div>
                <pre className="overflow-x-auto rounded-lg bg-terminal p-2.5 font-mono-code text-[11px] text-zinc-300">
                  {ev.rawJson}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
