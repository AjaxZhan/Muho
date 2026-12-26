import { tr } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  RotateCcw,
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Server,
  Inbox,
  GitFork,
  Kanban,
  FileCode2,
} from 'lucide-react';
import { Mission } from '../types/muho';
import { shortHost } from './StatusBadge';
import { DaemonHealthResult } from '../api/daemonClient';
import { DaemonConnectionState } from '../utils/daemonConnection';
import { computeMissionReconcileIssues } from '../utils/missionYaml';
import { PortsPopover } from './PortsPopover';

interface StatusBarProps {
  mission?: Mission;
  liveMode: boolean;
  connectionState?: DaemonConnectionState;
  daemonHealth: DaemonHealthResult | null;
  restartingDaemon?: boolean;
  onReconnectDaemon: (bootstrapCode?: string) => void;
  onRestartDaemon?: () => void;
  onOpenReconcileModal: () => void;
  onOpenInbox: () => void;
  onOpenMissionTree: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  mission,
  liveMode,
  connectionState,
  daemonHealth,
  restartingDaemon = false,
  onReconnectDaemon,
  onRestartDaemon,
  onOpenReconcileModal,
  onOpenInbox,
  onOpenMissionTree,
}) => {
  const effectiveState: DaemonConnectionState =
    connectionState ?? (liveMode ? 'connected' : 'demo');
  const isConnected = effectiveState === 'connected';
  const isReconnecting = effectiveState === 'reconnecting';
  const isRevoked = effectiveState === 'revoked';
  const [connMenuOpen, setConnMenuOpen] = useState(false);
  const [bootstrapDraft, setBootstrapDraft] = useState('');
  const [copiedMachine, setCopiedMachine] = useState<string | null>(null);
  const connRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!connMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (connRef.current && !connRef.current.contains(e.target as Node)) {
        setConnMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [connMenuOpen]);

  const reconcileIssues = mission ? computeMissionReconcileIssues(mission.nodes) : [];
  const hasOffline = reconcileIssues.some((i) => i.state === 'machine_offline');
  const openInboxCount = mission ? mission.inboxItems.filter((i) => !i.resolved).length : 0;
  const doneCards = mission ? mission.kanbanCards.filter((c) => c.status === 'done').length : 0;

  const copyLoginCmd = (machine: string) => {
    navigator.clipboard?.writeText(`hc machine login ${machine}`);
    setCopiedMachine(machine);
    window.setTimeout(() => setCopiedMachine((curr) => (curr === machine ? null : curr)), 1400);
  };

  return (
    <footer className="muho-status flex h-8 shrink-0 items-center justify-between border-t border-hairline bg-rail px-4 text-[12.5px] text-secondary select-none">
      {/* Left: Daemon connection & Reconcile status */}
      <div className="flex items-center gap-3">
        <div ref={connRef} className="relative">
          <button
            type="button"
            aria-expanded={connMenuOpen}
            onClick={() => setConnMenuOpen((v) => !v)}
            className="status-control status-connection inline-flex items-center gap-1.5 hover:text-primary transition-colors cursor-pointer"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                restartingDaemon || isReconnecting
                  ? 'bg-amber-500 animate-pulse'
                  : isConnected
                    ? 'bg-emerald-500'
                    : isRevoked
                      ? 'bg-rose-500'
                      : 'bg-zinc-400'
              }`}
            />
            <span>
              {restartingDaemon
                ? tr('重启中…')
                : isReconnecting
                  ? tr('重连中…')
                  : isConnected
                    ? 'Live'
                    : isRevoked
                      ? tr('认证失效')
                      : 'Demo'}
            </span>
            {isConnected && !restartingDaemon && daemonHealth?.daemon?.version && (
              <span className="status-version font-mono-code text-[12px] text-muted">
                v{daemonHealth.daemon.version}
              </span>
            )}
            {isConnected && !restartingDaemon && daemonHealth?.hc?.version && (
              <span className="status-version font-mono-code text-[12px] text-muted">
                · hc {daemonHealth.hc.version}
              </span>
            )}
          </button>

          {connMenuOpen && (
            <div className="muho-popover status-popover absolute left-0 bottom-full mb-2 z-50 w-80 rounded-xl border border-strong bg-surface p-3 shadow-xl text-[12px] space-y-3 select-text">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-primary">
                  <Server className="h-3.5 w-3.5 text-secondary" />
                  <span>
                    {isConnected
                      ? 'Muho Server'
                      : isReconnecting
                        ? tr('正在重连 Muho Server…')
                        : isRevoked
                          ? tr('客户端认证已失效')
                          : tr('离线 Demo 模式')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setConnMenuOpen(false);
                    onReconnectDaemon();
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  {isReconnecting ? tr('立即重连') : tr('刷新')}
                </button>
              </div>

              {isConnected ? (
                <div className="space-y-2">
                  <div className="rounded-lg border border-hairline bg-rail px-2.5 py-2 font-mono-code text-[11px] text-secondary space-y-0.5">
                    {daemonHealth?.daemon && (
                      <div>
                        muho:{' '}
                        <span className="text-primary">
                          {daemonHealth.daemon.version ? `v${daemonHealth.daemon.version}` : 'unknown'}
                        </span>
                        {' · '}pid <span className="text-primary">{daemonHealth.daemon.pid}</span>
                      </div>
                    )}
                    <div>
                      hc-core: <span className="text-primary">{daemonHealth?.hc?.version ?? 'online'}</span>
                    </div>
                    {daemonHealth?.hc && (
                      <div>
                        live panes: <span className="text-primary">{daemonHealth.hc.live}</span> · finished:{' '}
                        <span className="text-primary">{daemonHealth.hc.finished}</span>
                      </div>
                    )}
                  </div>
                  {onRestartDaemon && (
                    <button
                      type="button"
                      disabled={restartingDaemon}
                      onClick={() => {
                        setConnMenuOpen(false);
                        onRestartDaemon();
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-hairline bg-rail px-2.5 py-1.5 text-[11.5px] font-medium text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className={`h-3 w-3 ${restartingDaemon ? 'animate-spin' : ''}`} />
                      <span>{restartingDaemon ? tr('正在重启 Server…') : tr('重启 Muho Server（不中断终端）')}</span>
                    </button>
                  )}

                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-muted">{tr('执行机连接')}</div>
                    <div className="flex items-center justify-between rounded-lg border border-hairline bg-surface px-2.5 py-1.5 font-mono-code text-[11px]">
                      <span className="text-primary">{shortHost('local')}</span>
                      <span className="text-emerald-600 dark:text-emerald-400">{tr('已连接')}</span>
                    </div>
                    {(daemonHealth?.machines ?? []).map((m) => (
                      <div
                        key={m.name}
                        className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 font-mono-code text-[11px]"
                      >
                        <span className="truncate text-primary">{m.name}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={
                              m.state === 'connected'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {m.state}
                          </span>
                          {m.state !== 'connected' && (
                            <button
                              type="button"
                              onClick={() => copyLoginCmd(m.name)}
                              className="inline-flex items-center gap-0.5 rounded border border-hairline bg-rail px-1.5 py-0.5 text-[10px] text-secondary hover:text-primary cursor-pointer"
                            >
                              {copiedMachine === m.name ? (
                                <Check className="h-2.5 w-2.5 text-emerald-500" />
                              ) : (
                                <Copy className="h-2.5 w-2.5" />
                              )}
                              login
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : isReconnecting ? (
                <div className="space-y-2.5">
                  <p className="text-[11.5px] text-secondary leading-relaxed">
                    {tr('与 Muho Server 的连接暂时中断（例如服务端正在重启或网络抖动），后台正在自动重连，恢复后将自动续接所有终端。')}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setConnMenuOpen(false);
                      onReconnectDaemon();
                    }}
                    className="toolbar-primary flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{tr('立即尝试重连')}</span>
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setConnMenuOpen(false);
                    onReconnectDaemon(bootstrapDraft.trim() || undefined);
                    setBootstrapDraft('');
                  }}
                  className="space-y-2.5"
                >
                  <p className="text-[11.5px] text-secondary leading-relaxed">
                    {isRevoked ? (
                      tr('当前客户端令牌已失效或被远端吊销，请重新配对 Server 或粘贴新的一次性登录码：')
                    ) : (
                      <>
                        {tr('终端运行')} <code className="font-mono-code text-primary">muho serve</code> {tr('后点击连接，或粘贴一次性登录码：')}
                      </>
                    )}
                  </p>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted" />
                      <input
                        value={bootstrapDraft}
                        onChange={(e) => setBootstrapDraft(e.target.value)}
                        placeholder={tr('bootstrap code（可选）')}
                        className="w-full rounded-lg border border-hairline bg-surface pl-7 pr-2.5 py-1.5 font-mono-code text-[11px] text-primary focus:border-accent focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      className="toolbar-primary rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-medium hover:opacity-90 cursor-pointer shrink-0"
                    >
                      {tr('连接')}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>

        <PortsPopover liveMode={liveMode} machines={daemonHealth?.machines} />

        {mission && (
          <button
            type="button"
            onClick={onOpenReconcileModal}
            className={`status-control inline-flex items-center gap-1 hover:text-primary transition-colors cursor-pointer ${
              reconcileIssues.length > 0
                ? hasOffline
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-amber-700 dark:text-amber-300'
                : 'text-secondary'
            }`}
          >
            {reconcileIssues.length > 0 ? (
              <>
                <AlertTriangle className="h-3 w-3" />
                <span>{reconcileIssues.length} {tr('漂移')}</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-3 w-3 text-muted" />
                <span>{tr('已对齐')}</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Right: Quiet contextual counters & shortcuts */}
      <div className="flex items-center gap-3.5 text-muted">
        {mission && (
          <>
            <button
              type="button"
              onClick={onOpenInbox}
              title={tr('打开 Inbox')}
              aria-label={`Inbox · ${openInboxCount}`}
              className={`status-control status-inbox inline-flex items-center gap-1 hover:text-primary transition-colors cursor-pointer ${
                openInboxCount > 0 ? 'text-amber-700 dark:text-amber-300 font-medium' : ''
              }`}
            >
              <Inbox className="h-3 w-3" />
              <span className={openInboxCount > 0 ? 'toolbar-count' : undefined}>{openInboxCount}</span>
            </button>
            <span className="status-summary hidden sm:inline font-mono-code text-[12px]">
              <GitFork className="hidden" />
              <span>{tr('{0} 节点', mission.nodes.length)}</span>
              <span aria-hidden="true"> · </span>
              <Kanban className="hidden" />
              <span>{tr('看板')} {doneCards}/{mission.kanbanCards.length}</span>
            </span>
            <button
              type="button"
              onClick={onOpenMissionTree}
              className="status-control hidden sm:inline-flex items-center gap-1 font-mono-code text-[12px] hover:text-primary transition-colors cursor-pointer"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              <span>.muho</span>
            </button>
          </>
        )}
      </div>
    </footer>
  );
};
