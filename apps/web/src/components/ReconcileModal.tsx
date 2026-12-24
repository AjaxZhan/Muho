import { tr } from '../i18n';
import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  RefreshCw,
  CheckCircle2,
  ArrowRight,
  Terminal,
  Copy,
  Check,
  Loader2,
  AlertTriangle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { Mission, ReconcileState } from '../types/muho';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { daemonApi, DaemonReconcileEntry } from '../api/daemonClient';
import { MachinePill, ReconcileStateBadge } from './StatusBadge';

interface ReconcileModalProps {
  mission: Mission;
  liveMode?: boolean;
  onClose: () => void;
  onExecuteReconcile: (options?: { respawnStopped?: boolean }) => void;
  onRestartNode?: (nodeId: string) => void;
  onRemoveNode?: (nodeId: string) => void;
}

interface DisplayIssue {
  nodeId: string;
  machine: string;
  state: ReconcileState;
  desired: string;
  live: string;
  plannedAction: string;
}

const ACTION_LABELS: Record<string, string> = {
  get none() { return tr('已对齐，无需变更'); },
  get spawn() { return tr('在目标机器创建受管 hc 窗口并启动'); },
  get resume() { return tr('原坐标重建退出窗口（Agent 节点执行 --resume 恢复会话）'); },
  get hot_label() { return tr('热更新 hc terminal labels（零重启对齐）'); },
  get cold_restart() { return tr('冷迁移重建（节点机器已变更，需显式确认后重建）'); },
  get prompt_login() { return tr('远端机器离线，暂停变更（请先执行 hc machine login）'); },
  get adopt_or_kill() { return tr('检测到重复孤立窗口，保留现场供人工确认（绝不静默 kill）'); },
};

export const ReconcileModal: React.FC<ReconcileModalProps> = ({
  mission,
  liveMode = false,
  onClose,
  onExecuteReconcile,
  onRestartNode,
  onRemoveNode,
}) => {
  const [respawnStopped, setRespawnStopped] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [liveEntries, setLiveEntries] = useState<DaemonReconcileEntry[] | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const fetchLiveDryRun = useCallback(async () => {
    if (!liveMode) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await daemonApi.reconcileMission(mission.id, {
        dryRun: true,
        respawnStopped,
      });
      setLiveEntries(res.before);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [liveMode, mission.id, respawnStopped]);

  useEffect(() => {
    void fetchLiveDryRun();
  }, [fetchLiveDryRun]);

  const nodeById = new Map(mission.nodes.map((n) => [n.id, n]));

  const isActionableLiveEntry = (e: DaemonReconcileEntry): boolean => {
    if (e.state === 'missing') return e.action === 'spawn';
    if (e.state === 'stopped') return respawnStopped && (e.action === 'resume' || e.action === 'spawn');
    if (e.state === 'drifted') return e.action === 'hot_label';
    return false;
  };

  const issues: DisplayIssue[] = liveMode && liveEntries
    ? liveEntries
        .filter((e) => e.state !== 'synced')
        .map((e) => {
          const n = nodeById.get(e.nodeId);
          const plannedAction =
            e.state === 'stopped' && !respawnStopped
              ? tr('已退出（默认不自动复活；可按需单独重启或移除，或勾选 --respawn-stopped）')
              : (ACTION_LABELS[e.action] ?? e.action);
          return {
            nodeId: e.nodeId,
            machine: n?.hc.machine ?? 'local',
            state: e.state,
            desired: n
              ? `${n.hc.machine} · ${n.hc.space}/${n.hc.tag} (parent=${n.parent ?? 'null'})`
              : e.nodeId,
            live: e.hcAddress ? `${e.hcAddress} · ${e.detail}` : e.detail,
            plannedAction,
          };
        })
    : computeMissionReconcileIssues(mission.nodes);

  const actionableCount = liveMode && liveEntries
    ? liveEntries.filter(isActionableLiveEntry).length
    : issues.length;

  const hasOffline = issues.some((i) => i.state === 'machine_offline');

  const copyCommand = (cmd: string) => {
    navigator.clipboard?.writeText(cmd);
    setCopiedCmd(cmd);
    window.setTimeout(() => setCopiedCmd((curr) => (curr === cmd ? null : curr)), 1500);
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <h2 className="text-[14.5px] font-semibold text-primary truncate">
              Topology Reconcile
            </h2>
            {liveMode && (
              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono-code text-[10px] text-emerald-700 dark:text-emerald-300 shrink-0">
                Live
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {liveMode && (
              <button
                type="button"
                onClick={() => void fetchLiveDryRun()}
                disabled={loading}
                title={tr('重新检测 hc-core 实时状态')}
                className="inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 shrink-0 ${loading ? 'animate-spin' : ''}`} />
                <span>{tr('刷新')}</span>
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

        {/* Options bar in Live mode */}
        {liveMode && (
          <div className="flex items-center justify-between border-b border-hairline bg-elevated/35 px-5 py-2 text-[11.5px]">
            <label className="inline-flex items-center gap-2 text-primary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={respawnStopped}
                onChange={(e) => setRespawnStopped(e.target.checked)}
                className="accent-amber-500"
              />
              <span>
                {tr('自动重建已退出节点（')}<code className="font-mono-code text-[11px]">--respawn-stopped</code>）
              </span>
            </label>
            <span className="font-mono-code text-[10.5px] text-muted">
              POST /reconcile?dry_run=true
            </span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5 space-y-3 bg-canvas">
          {loading ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-hairline bg-surface p-8 text-center gap-2.5">
              <Loader2 className="h-6 w-6 animate-spin text-sky-500" />
              <div className="text-[12.5px] text-secondary">
                {tr('正在比对 mission.yaml 与 hc-core 实时运行态…')}
              </div>
            </div>
          ) : errorMsg ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 flex items-start gap-2.5 text-[12px] text-rose-700 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">{tr('Dry-Run 检测失败')}</div>
                <div className="mt-1 font-mono-code text-[11px] opacity-90">{errorMsg}</div>
              </div>
            </div>
          ) : issues.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-6 text-center space-y-1.5">
              <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 mx-auto" />
              <div className="text-[13.5px] font-semibold text-primary">
                {tr('全部')} {mission.nodes.length} {tr('个受管节点均已对齐')}
              </div>
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-hairline bg-surface px-3.5 py-2.5 font-mono-code text-[11.5px] text-secondary flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                <span>
                  $ muho reconcile {mission.id} --dry-run
                  {respawnStopped ? ' --respawn-stopped' : ''} {tr('→ 发现')} {issues.length} {tr('个非对齐节点')}
                </span>
              </div>

              {issues.map((issue) => {
                const loginCmd = `hc machine login ${issue.machine}`;
                return (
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

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sky-500/10 border border-sky-500/20 px-3 py-2 text-[11.5px] text-sky-800 dark:text-sky-200">
                      <div className="flex items-center gap-1.5">
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                        <span>
                          <strong>{tr('计划动作：')}</strong>
                          {issue.plannedAction}
                        </span>
                      </div>

                      {issue.state === 'stopped' && (onRestartNode || onRemoveNode) && (
                        <div className="flex items-center gap-1.5">
                          {onRestartNode && (
                            <button
                              type="button"
                              onClick={() => {
                                onRestartNode(issue.nodeId);
                                onClose();
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" />
                              {tr('重启')}
                            </button>
                          )}
                          {onRemoveNode && (
                            <button
                              type="button"
                              onClick={() => onRemoveNode(issue.nodeId)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              {tr('移除')}
                            </button>
                          )}
                        </div>
                      )}

                      {issue.state === 'machine_offline' && issue.machine !== 'local' && (
                        <button
                          type="button"
                          onClick={() => copyCommand(loginCmd)}
                          className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-surface px-2 py-0.5 font-mono-code text-[10.5px] text-primary hover:bg-elevated cursor-pointer"
                        >
                          {copiedCmd === loginCmd ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-500" />
                              {tr('已复制')}
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3 text-muted" />
                              {loginCmd}
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3">
          <span className="text-[11.5px] text-muted">
            {hasOffline
              ? liveMode
                ? tr('离线机器需先在终端执行 hc machine login')
                : tr('将模拟恢复离线机器连接')
              : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg border border-hairline bg-surface px-3.5 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
            >
              {tr('关闭')}
            </button>
            {actionableCount > 0 && !loading && (
              <button
                onClick={() => onExecuteReconcile({ respawnStopped })}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-[12px] font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {tr('执行 Reconcile (')}{actionableCount})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
