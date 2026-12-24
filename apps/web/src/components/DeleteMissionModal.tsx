import { tr } from '../i18n';
import React, { useState } from 'react';
import { AlertTriangle, X, Trash2 } from 'lucide-react';
import { Mission } from '../types/muho';

export interface DeleteMissionOptions {
  killTerminals: boolean;
  archiveSessions: boolean;
  purgeFiles: boolean;
}

interface DeleteMissionModalProps {
  mission: Mission;
  onConfirm: (options: DeleteMissionOptions) => Promise<void> | void;
  onClose: () => void;
}

export const DeleteMissionModal: React.FC<DeleteMissionModalProps> = ({
  mission,
  onConfirm,
  onClose,
}) => {
  const [killTerminals, setKillTerminals] = useState(true);
  const [archiveSessions, setArchiveSessions] = useState(true);
  const [purgeFiles, setPurgeFiles] = useState(false);
  const [confirmInput, setConfirmInput] = useState('');
  const [deleting, setDeleting] = useState(false);

  const workingNodes = mission.nodes.filter((n) => n.status === 'working');
  const requiresIdConfirm = workingNodes.length > 0;
  const canConfirm = !requiresIdConfirm || confirmInput.trim() === mission.id;

  const handleConfirm = async () => {
    if (!canConfirm) return;
    setDeleting(true);
    try {
      await onConfirm({ killTerminals, archiveSessions, purgeFiles });
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-lg rounded-xl border border-strong bg-surface shadow-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
            <AlertTriangle className="h-4.5 w-4.5" />
            <h2 className="text-[15px] font-semibold">{tr('删除 Mission ·')} {mission.id}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-[13px]">
          <p className="text-secondary leading-relaxed">
            {tr('仅处置 Muho 托管的控制面资源（共')} {mission.nodes.length} {tr('个声明节点）。')}
            <strong className="text-primary">{tr('绝不会删除你的业务源码仓库或外部工作目录。')}</strong>
          </p>

          {workingNodes.length > 0 && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300 space-y-1">
              <div className="font-medium">
                {tr('当前有')} {workingNodes.length} {tr('个运行中（working）节点：')}
              </div>
              <div className="font-mono-code text-[12px]">
                {workingNodes.map((n) => n.id).join(', ')}
              </div>
            </div>
          )}

          <div className="space-y-2.5 rounded-lg border border-hairline bg-canvas/40 p-3.5">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={killTerminals}
                onChange={(e) => setKillTerminals(e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-primary">{tr('终止关联的 hc 活终端')}</div>
                <div className="text-[12px] text-muted">
                  {tr('取消勾选则仅解除 Muho 纳管，保留底层终端继续运行')}
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={archiveSessions}
                onChange={(e) => setArchiveSessions(e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-primary">{tr('删除前归档活跃 Agent 会话（推荐）')}</div>
                <div className="text-[12px] text-muted">
                  {tr('将所有带 session_id 的节点镜像转存至全局归档库，日后仍可在设置中检索恢复')}
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={purgeFiles}
                onChange={(e) => setPurgeFiles(e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-rose-600 dark:text-rose-400">
                  {tr('物理清除 .muho/missions/')}{mission.id}{tr('/ 目录')}
                </div>
                <div className="text-[12px] text-muted">
                  {tr('默认仅移入 .muho/.trash/ 软删除；勾选后不可恢复')}
                </div>
              </div>
            </label>
          </div>

          {requiresIdConfirm && (
            <div>
              <label className="block text-[12px] text-secondary mb-1.5">
                {tr('为防止误删运行中任务，请输入')} <code className="font-mono-code font-semibold">{mission.id}</code> {tr('确认：')}
              </label>
              <input
                value={confirmInput}
                onChange={(e) => setConfirmInput(e.target.value)}
                placeholder={mission.id}
                className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[13px] text-primary focus:border-rose-500 focus:outline-none"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-hairline px-4 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
          >
            {tr('取消')}
          </button>
          <button
            type="button"
            disabled={!canConfirm || deleting}
            onClick={() => void handleConfirm()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-[13px] font-medium text-white hover:bg-rose-700 disabled:opacity-40 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{deleting ? tr('删除中…') : tr('确认删除')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
