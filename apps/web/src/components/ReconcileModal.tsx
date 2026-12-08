import React from 'react';
import { X, RefreshCw, CheckCircle2, ArrowRight, Terminal } from 'lucide-react';
import { Mission } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { MachinePill, ReconcileStateBadge } from './StatusBadge';

interface ReconcileModalProps {
  mission: Mission;
  onClose: () => void;
  onExecuteReconcile: () => void;
}

export const ReconcileModal: React.FC<ReconcileModalProps> = ({
  mission,
  onClose,
  onExecuteReconcile,
}) => {
  const issues = computeMissionReconcileIssues(mission.nodes);

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <RefreshCw className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              <h2 className="text-[14.5px] font-semibold text-primary">
                Topology Reconciler · Dry-Run 变更预览
              </h2>
            </div>
            <p className="text-[11.5px] text-secondary mt-0.5">
              对比 <code className="font-mono-code">mission.yaml</code> 声明态与{' '}
              <code className="font-mono-code">hc-core</code> 运行态（支持{' '}
              <code className="font-mono-code">stopped / drifted / machine_offline / missing / orphaned</code>）
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3 bg-canvas">
          {issues.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-6 text-center space-y-2">
              <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 mx-auto" />
              <div className="text-[13.5px] font-semibold text-primary">
                全部 {mission.nodes.length} 个受管节点均处于 synced 状态
              </div>
              <p className="text-[12px] text-secondary">
                所有跨机 <code className="font-mono-code">hc.address</code>、逻辑父子{' '}
                <code className="font-mono-code">muho.parent</code> 标签与机器健康度均已对齐，无需执行变更。
              </p>
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-hairline bg-surface px-3.5 py-2.5 font-mono-code text-[11.5px] text-secondary flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                <span>
                  $ muho reconcile {mission.id} --dry-run → 发现 {issues.length} 个待对齐节点
                </span>
              </div>

              {issues.map((issue) => (
                <div
                  key={issue.nodeId}
                  className="rounded-xl border border-hairline bg-surface p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-code text-[13px] font-semibold text-primary">
                        {issue.nodeId}
                      </span>
                      <MachinePill
                        machine={issue.machine}
                        offline={issue.state === 'machine_offline'}
                      />
                    </div>
                    <ReconcileStateBadge state={issue.state} />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px] font-mono-code">
                    <div className="rounded-lg border border-hairline bg-elevated/50 p-2.5">
                      <div className="text-[10px] uppercase text-muted mb-1">
                        Desired (mission.yaml)
                      </div>
                      <div className="text-primary break-all">{issue.desired}</div>
                    </div>
                    <div className="rounded-lg border border-hairline bg-elevated/50 p-2.5">
                      <div className="text-[10px] uppercase text-muted mb-1">
                        Live (hc-core)
                      </div>
                      <div className="text-amber-800 dark:text-amber-300 break-all">
                        {issue.live}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 rounded-lg bg-sky-500/10 border border-sky-500/20 px-3 py-2 text-[11.5px] text-sky-800 dark:text-sky-200">
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                    <span>
                      <strong>计划动作：</strong>
                      {issue.plannedAction}
                    </span>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3.5">
          <span className="text-[11.5px] text-muted">
            {issues.some((i) => i.state === 'machine_offline')
              ? '提示：执行将模拟完成 hc machine login 续签并恢复隧道与投递队列'
              : '所有对齐动作均写入 Append-Only Event Ledger'}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg border border-hairline bg-surface px-3.5 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
            >
              关闭
            </button>
            {issues.length > 0 && (
              <button
                onClick={onExecuteReconcile}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-[12px] font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                执行 Reconcile ({issues.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
