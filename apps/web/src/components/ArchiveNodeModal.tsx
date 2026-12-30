import { tr } from '../i18n';
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Archive, CheckCircle2, X } from 'lucide-react';
import { daemonApi } from '../api/daemonClient';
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
  childNotice?: string | null;
  onConfirm: (payload: ArchiveNodePayload) => Promise<void> | void;
  onClose: () => void;
}

export const ArchiveNodeModal: React.FC<ArchiveNodeModalProps> = ({
  missionId,
  node,
  childNotice,
  onConfirm,
  onClose,
}) => {
  const [title, setTitle] = useState(node.description || node.agent?.role || node.id);
  const [summary, setSummary] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [dropWorktree, setDropWorktree] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [wtStatus, setWtStatus] = useState<{
    checked: boolean;
    dirty: boolean;
    changedFilesCount: number;
    sampleFiles: string[];
  }>({ checked: false, dirty: false, changedFilesCount: 0, sampleFiles: [] });

  const isWorktree = node.workspace.isolation === 'git-worktree';

  useEffect(() => {
    if (!isWorktree) return;
    let active = true;
    daemonApi
      .getNodeWorktreeStatus(missionId, node.id)
      .then((res) => {
        if (!active) return;
        setWtStatus({
          checked: true,
          dirty: Boolean(res.dirty),
          changedFilesCount: res.changedFilesCount ?? 0,
          sampleFiles: res.sampleFiles ?? [],
        });
      })
      .catch(() => {
        if (!active) return;
        setWtStatus({ checked: false, dirty: false, changedFilesCount: 0, sampleFiles: [] });
      });
    return () => {
      active = false;
    };
  }, [isWorktree, missionId, node.id]);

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
    >
      <div className="w-full max-w-lg rounded-xl border border-strong bg-surface shadow-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2 text-primary">
            <Archive className="h-4 w-4 text-accent" />
            <h2 className="text-[15px] font-semibold">
              {tr('归档会话 ·')} <span className="font-mono-code">{node.id}</span>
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
              {tr('只归档会话记忆（不保留活跃节点）：释放 PTY 并从')} <code className="font-mono-code">{missionId}/mission.yaml</code> {tr('移除，随时可在「设置 → 会话归档」一键恢复。')}
            </div>
            {childNotice && <p className="wrap-anywhere">{childNotice}</p>}
            <div className="font-mono-code text-[11.5px] text-muted">
              {node.agent?.client ?? 'agent'} · {node.hc.machine} · {node.workspace.path}
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">{tr('归档标题')}</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr('如：导师国家自然基金申报书初稿')}
              className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 text-[13px] text-primary focus:border-strong focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">
              {tr('一句话摘要（便于日后检索）')}
            </label>
            <textarea
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder={tr('记录当前进展或关键产出路径…')}
              className="w-full rounded-lg border border-hairline bg-canvas/50 p-2.5 text-[12.5px] text-primary focus:border-strong focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">
              {tr('标签（逗号分隔，可选）')}
            </label>
            <input
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              placeholder="proposal, temporary, nsfc"
              className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary focus:border-strong focus:outline-none"
            />
          </div>

          {isWorktree ? (
            <div className="space-y-2">
              {wtStatus.checked ? (
                wtStatus.dirty ? (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[12px] text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                    <div className="space-y-1">
                      <div className="font-medium">
                        {tr('检测到')} {wtStatus.changedFilesCount} {tr('处未提交改动，建议保留 worktree')}
                      </div>
                      {wtStatus.sampleFiles.length > 0 ? (
                        <div className="font-mono-code text-[11px] opacity-85 truncate">
                          {wtStatus.sampleFiles.join(' · ')}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-[12px] text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{tr('工作树干净（无未提交改动），可按需保留或安全清理临时 worktree')}</span>
                  </div>
                )
              ) : null}
              <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-canvas/40 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dropWorktree}
                  onChange={(e) => setDropWorktree(e.target.checked)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-medium text-primary">{tr('同时清理临时 git-worktree 目录')}</div>
                  <div className="text-[11.5px] text-muted">
                    {tr('默认保留 worktree 以支持原目录原生 Resume；清理后下次恢复将自动切回主仓库并走镜像摘要降级恢复')}
                  </div>
                </div>
              </label>
            </div>
          ) : (
            <div className="text-[11.5px] text-muted">
              {tr('普通工作目录文件不会被删除，仅关闭终端并释放活跃节点。')}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg border border-hairline px-4 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
            >
              {tr('取消')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Archive className="h-3.5 w-3.5" />
              <span>{submitting ? tr('归档中…') : tr('归档会话')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
