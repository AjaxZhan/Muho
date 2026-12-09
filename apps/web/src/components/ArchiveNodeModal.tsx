import React, { useState } from 'react';
import { Archive, X } from 'lucide-react';
import { MuhoNode } from '../types/muho';

export interface ArchiveNodePayload {
  title: string;
  summary: string;
  tags: string[];
  drop_worktree: boolean;
}

interface ArchiveNodeModalProps {
  missionId: string;
  node: MuhoNode;
  onConfirm: (payload: ArchiveNodePayload) => Promise<void> | void;
  onClose: () => void;
}

export const ArchiveNodeModal: React.FC<ArchiveNodeModalProps> = ({
  missionId,
  node,
  onConfirm,
  onClose,
}) => {
  const [title, setTitle] = useState(node.description || node.agent?.role || node.id);
  const [summary, setSummary] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [dropWorktree, setDropWorktree] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isWorktree = node.workspace.isolation === 'git-worktree';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const tags = tagsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await onConfirm({
        title: title.trim() || node.id,
        summary: summary.trim(),
        tags,
        drop_worktree: isWorktree && dropWorktree,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-strong bg-surface shadow-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2 text-primary">
            <Archive className="h-4 w-4 text-accent" />
            <h2 className="text-[15px] font-semibold">
              归档会话 · <span className="font-mono-code">{node.id}</span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-[13px]">
          <div className="rounded-lg border border-hairline bg-canvas/50 p-3 text-[12.5px] text-secondary space-y-1">
            <div>
              只归档会话记忆（不保留活跃节点）：释放 PTY 并从 <code className="font-mono-code">{missionId}/mission.yaml</code> 移除，随时可在「设置 → 会话归档搜索」一键恢复。
            </div>
            <div className="font-mono-code text-[11.5px] text-muted">
              {node.agent?.client ?? 'agent'} · {node.hc.machine} · {node.workspace.path}
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">归档标题</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="如：导师国家自然基金申报书初稿"
              className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 text-[13px] text-primary focus:border-strong focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">
              一句话摘要（便于日后检索）
            </label>
            <textarea
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="记录当前进展或关键产出路径…"
              className="w-full rounded-lg border border-hairline bg-canvas/50 p-2.5 text-[12.5px] text-primary focus:border-strong focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">
              标签（逗号分隔，可选）
            </label>
            <input
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              placeholder="proposal, temporary, nsfc"
              className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary focus:border-strong focus:outline-none"
            />
          </div>

          {isWorktree ? (
            <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-canvas/40 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={dropWorktree}
                onChange={(e) => setDropWorktree(e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-primary">同时清理临时 git-worktree 目录</div>
                <div className="text-[11.5px] text-muted">
                  默认保留 worktree 以支持原目录原生 Resume；清理后下次恢复将自动切回主仓库并走镜像摘要降级恢复
                </div>
              </div>
            </label>
          ) : (
            <div className="text-[11.5px] text-muted">
              普通工作目录文件不会被删除，仅关闭终端并释放活跃节点。
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg border border-hairline px-4 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Archive className="h-3.5 w-3.5" />
              <span>{submitting ? '归档中…' : '归档会话'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
