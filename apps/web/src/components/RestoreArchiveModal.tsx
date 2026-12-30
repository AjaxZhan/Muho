import { tr, getLocale } from '../i18n';
import React, { useMemo, useState } from 'react';
import { RotateCcw, X, Info, Sparkles } from 'lucide-react';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../config/harnesses';
import { ArchivedSessionItem, HarnessClient, Mission } from '../types/muho';
import type { DaemonMachineInfo } from '../api/daemonClient';
import { buildMachineSelectOptions } from '../utils/machineOptions';
import { DirectoryPicker } from './DirectoryPicker';
import { Select, SelectOption } from './Select';

export interface RestoreArchivePayload {
  mission_id: string;
  node_id: string;
  parent: string | null;
  machine: string;
  workspace_path: string;
  client: HarnessClient;
  model?: string;
  effort?: string;
  fallback_bootstrap: boolean;
}

interface RestoreArchiveModalProps {
  archive: ArchivedSessionItem;
  missions: Mission[];
  liveMode?: boolean;
  availableMachines?: DaemonMachineInfo[];
  onConfirm: (payload: RestoreArchivePayload) => Promise<void> | void;
  onClose: () => void;
}

const RESUME_HINT: Record<HarnessClient, string> = Object.fromEntries(
  HARNESS_CLIENTS.map((id) => [id, HARNESS_UI_META[id].resumeHint]),
) as Record<HarnessClient, string>;

export const RestoreArchiveModal: React.FC<RestoreArchiveModalProps> = ({
  archive,
  missions,
  liveMode = false,
  availableMachines = [],
  onConfirm,
  onClose,
}) => {
  const defaultMissionId =
    missions.find((m) => m.id === archive.mission_id)?.id ?? missions[0]?.id ?? '';
  const [missionId, setMissionId] = useState(defaultMissionId);
  const [nodeId, setNodeId] = useState(`${archive.origin_node_id}_r1`);
  const [parent, setParent] = useState<string>('');
  const [machine, setMachine] = useState(archive.machine);
  const [workspacePath, setWorkspacePath] = useState(archive.workspace_path);
  const [client, setClient] = useState<HarnessClient>(archive.client);
  const [fallbackBootstrap, setFallbackBootstrap] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const selectedMission = missions.find((m) => m.id === missionId);

  const machineOptions = useMemo<SelectOption[]>(
    () =>
      buildMachineSelectOptions({
        machines: availableMachines,
        extraMachines: [
          archive.machine,
          ...(selectedMission?.nodes.map((n) => n.hc.machine) ?? []),
        ],
        currentMachine: machine,
      }),
    [getLocale(), availableMachines, archive.machine, selectedMission, machine],
  );

  const fallbackReason = useMemo(() => {
    if (fallbackBootstrap) return tr('已勾选强制镜像摘要降级恢复');
    if (archive.resume_mode !== 'native' || !archive.session_id) return tr('归档时未捕获原生 session_id');
    if (machine.trim() !== archive.machine) return tr('目标机器已变更为 {0}', machine);
    if (client !== archive.client) return tr('客户端已切换（{0} → {1}）', archive.client, client);
    if (workspacePath.trim() !== archive.workspace_path) return tr('目标工作区已变更');
    if (archive.isolation === 'git-worktree' && !archive.worktree_preserved) {
      return tr('原 git-worktree 已在归档时清理');
    }
    return null;
  }, [getLocale(), archive, client, fallbackBootstrap, machine, workspacePath]);

  const isNative = fallbackReason === null;
  const missingWorkspace = machine !== archive.machine && !workspacePath.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!missionId || !nodeId.trim() || missingWorkspace) return;
    setRestoring(true);
    try {
      await onConfirm({
        mission_id: missionId,
        node_id: nodeId.trim(),
        parent: parent || null,
        machine: machine.trim() || archive.machine,
        workspace_path: workspacePath.trim() || archive.workspace_path,
        client,
        model: archive.model ?? undefined,
        effort: archive.effort ?? undefined,
        fallback_bootstrap: fallbackBootstrap,
      });
      onClose();
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-xl rounded-xl border border-strong bg-surface shadow-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2 text-primary">
            <RotateCcw className="h-4 w-4 text-accent" />
            <h2 className="text-[15px] font-semibold">{tr('恢复归档会话为新节点')}</h2>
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
          <div className="rounded-lg border border-hairline bg-canvas/50 p-3 space-y-1.5">
            <div className="font-semibold text-primary">{archive.title}</div>
            {archive.summary && <div className="text-[12.5px] text-secondary">{archive.summary}</div>}
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-mono-code text-muted">
              <span>{archive.archive_id}</span>
              <span>·</span>
              <span>origin: {archive.client}@{archive.machine}</span>
              {archive.session_id && (
                <>
                  <span>·</span>
                  <span>sid: {archive.session_id}</span>
                </>
              )}
            </div>
          </div>

          {/* Live Restore Mode Banner */}
          <div
            className={`flex items-start gap-2.5 rounded-lg border p-3 text-[12.5px] ${
              isNative
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                : 'border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-300'
            }`}
          >
            {isNative ? (
              <Sparkles className="h-4 w-4 mt-0.5 shrink-0" />
            ) : (
              <Info className="h-4 w-4 mt-0.5 shrink-0" />
            )}
            <div>
              <div className="font-semibold">
                {isNative ? tr('原生 CLI 1:1 Resume') : tr('Context-Bootstrap 降级恢复')}
              </div>
              <div className="mt-0.5 text-[12px] opacity-90">
                {isNative
                  ? tr('将在原机器与目录执行 {0}', RESUME_HINT[client])
                  : tr('{0}：将新建会话并自动注入历史镜像摘要与原路径继续执行。', fallbackReason)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">
                {tr('挂入目标 Mission')}
              </label>
              <select
                required
                value={missionId}
                onChange={(e) => {
                  setMissionId(e.target.value);
                  setParent('');
                }}
                className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-2.5 text-[13px] text-primary"
              >
                {missions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} ({m.name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">{tr('新节点 ID')}</label>
              <input
                required
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
                className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 font-mono-code text-[12.5px] text-primary"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">{tr('父节点 (可选)')}</label>
              <select
                value={parent}
                onChange={(e) => setParent(e.target.value)}
                className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-2.5 text-[12.5px] text-primary"
              >
                <option value="">{tr('根节点 (parent: null)')}</option>
                {(selectedMission?.nodes ?? []).map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">{tr('Harness 客户端')}</label>
              <select
                value={client}
                onChange={(e) => setClient(e.target.value as HarnessClient)}
                className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-2.5 text-[12.5px] text-primary"
              >
                {HARNESS_CLIENTS.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">{tr('运行机器')}</label>
              <Select
                size="md"
                mono
                searchable
                allowCustom
                customPlaceholder={tr('输入机器名…')}
                ariaLabel={tr('运行机器')}
                value={machine}
                options={machineOptions}
                onChange={(next) => {
                  if (machine === next) return;
                  setMachine(next);
                  setWorkspacePath(next === archive.machine ? archive.workspace_path : '');
                }}
                minMenuWidth={220}
                className="w-full h-9"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-secondary mb-1">{tr('工作区路径')}</label>
            <DirectoryPicker
              selectOnNavigate={false}
              size="md"
              ariaLabel={tr('工作区路径')}
              value={workspacePath}
              machine={machine}
              liveMode={liveMode}
              onChange={setWorkspacePath}
            />
          </div>

          <label className="flex items-center gap-2 text-[12px] text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={fallbackBootstrap}
              onChange={(e) => setFallbackBootstrap(e.target.checked)}
            />
            <span>{tr('强制使用 Context-Bootstrap 降级恢复（新建干净会话并注入历史摘要）')}</span>
          </label>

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
              disabled={restoring || !missionId || missingWorkspace}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{restoring ? tr('恢复中…') : tr('重建并恢复节点')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
