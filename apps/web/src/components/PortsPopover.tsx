import { tr } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Network,
  Plus,
  Radio,
  RefreshCw,
  Server,
  Square,
  X,
} from 'lucide-react';
import { hasSeenHint, rememberHint } from '../utils/workbenchTips';
import { isMacPlatform } from '../utils/terminalLinks';
import { daemonApi, ListeningPortInfo } from '../api/daemonClient';
import {
  buildLocalhostForwardUrl,
  DesktopBridgeInfo,
  getCachedDesktopBridge,
  invokeListPortForwards,
  invokeLocalClipboardWrite,
  invokeLocalOpenUrl,
  invokeStartPortForward,
  invokeStopPortForward,
  invokeStopServerPortForwards,
  PortForwardItem,
  subscribePortForwardsChanged,
  waitForDesktopBridge,
} from '../utils/desktopBridge';

export interface PortsPopoverProps {
  liveMode: boolean;
  /** Connected/known Execution Machines under the active Muho Server (for Layer 3 forwarding). */
  machines?: Array<{
    name: string;
    state: string;
    target?: string | null;
    host?: string | null;
    via?: boolean;
  }>;
  /** Optional override primarily for SSR / unit tests. */
  initialBridge?: DesktopBridgeInfo | null;
  initialForwards?: PortForwardItem[];
  initialOpen?: boolean;
}

const STATUS_DOT_CLASS: Record<string, string> = {
  active: 'bg-emerald-500',
  waiting: 'bg-amber-500',
  auth_error: 'bg-rose-500',
  error: 'bg-rose-500',
};

const STATUS_LABEL: Record<string, string> = {
  get active() { return tr('活跃'); },
  get waiting() { return tr('等待远端监听'); },
  get auth_error() { return tr('令牌失效'); },
  get error() { return tr('连接异常'); },
};

function getStatusDotClass(status: string): string {
  return STATUS_DOT_CLASS[status] ?? 'bg-zinc-400';
}

function getStatusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

export const PortsPopover: React.FC<PortsPopoverProps> = ({
  liveMode,
  machines,
  initialBridge,
  initialForwards,
  initialOpen = false,
}) => {
  const [bridge, setBridge] = useState<DesktopBridgeInfo | null>(
    () => initialBridge ?? getCachedDesktopBridge(),
  );
  const [forwards, setForwards] = useState<PortForwardItem[]>(() => initialForwards ?? []);
  const [open, setOpen] = useState(initialOpen);
  const [listeningPorts, setListeningPorts] = useState<ListeningPortInfo[]>([]);
  const [listeningSupported, setListeningSupported] = useState(true);
  const [loadingListening, setLoadingListening] = useState(false);

  const [targetPortDraft, setTargetPortDraft] = useState('');
  const [localPortDraft, setLocalPortDraft] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showForwardTip, setShowForwardTip] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const listeningSeqRef = useRef(0);

  const hasCapability = Boolean(bridge?.capabilities?.includes('port_forwarding'));
  const activeServerId = bridge?.activeServerId ?? 'local';
  const activeServerName = bridge?.activeServerName || activeServerId;
  const isRemoteServer = Boolean(bridge?.isRemoteServer);

  const selectableMachines = useMemo(() => {
    const list: Array<{ id: string; label: string; kind: 'server' | 'execution' }> = [];
    if (isRemoteServer) {
      list.push({ id: 'local', label: `${activeServerName} (Server)`, kind: 'server' });
    }
    for (const m of machines ?? []) {
      if (!m || !m.name || m.name === 'local') continue;
      if (m.state === 'connected' && !m.via && Boolean(m.target || m.host)) {
        list.push({ id: m.name, label: m.name, kind: 'execution' });
      }
    }
    return list;
  }, [isRemoteServer, activeServerName, machines]);

  const [selectedMachine, setSelectedMachine] = useState<string>(() =>
    isRemoteServer ? 'local' : (selectableMachines[0]?.id ?? 'local'),
  );

  // Derive effectiveMachine synchronously so render/submit never uses a stale machine ID (ADR-0014 P1-5)
  const effectiveMachine = useMemo(() => {
    if (selectableMachines.some((m) => m.id === selectedMachine)) {
      return selectedMachine;
    }
    return selectableMachines[0]?.id ?? 'local';
  }, [selectableMachines, selectedMachine]);

  const canForwardOnCurrentServer = selectableMachines.length > 0;

  const refreshForwards = useCallback(async () => {
    try {
      const items = await invokeListPortForwards();
      setForwards(items);
    } catch {
      // Ignore outside Desktop
    }
  }, []);

  const refreshListening = useCallback(async () => {
    const seq = ++listeningSeqRef.current;
    if (!canForwardOnCurrentServer || !liveMode) {
      setListeningPorts([]);
      setLoadingListening(false);
      return;
    }
    setListeningPorts([]);
    setLoadingListening(true);
    try {
      const res = await daemonApi.listListeningPorts(effectiveMachine);
      if (listeningSeqRef.current !== seq) return;
      setListeningSupported(res.supported);
      setListeningPorts(res.ports);
    } catch {
      if (listeningSeqRef.current !== seq) return;
      setListeningPorts([]);
    } finally {
      if (listeningSeqRef.current === seq) {
        setLoadingListening(false);
      }
    }
  }, [canForwardOnCurrentServer, liveMode, effectiveMachine]);

  useEffect(() => {
    if (initialBridge !== undefined) return;
    let active = true;
    void waitForDesktopBridge().then((info) => {
      if (active && info) {
        setBridge(info);
      }
    });
    const onBridgeReady = (ev: Event) => {
      const detail = (ev as CustomEvent<DesktopBridgeInfo | undefined>).detail;
      if (detail) setBridge(detail);
    };
    window.addEventListener('muho:bridge-ready', onBridgeReady);
    return () => {
      active = false;
      window.removeEventListener('muho:bridge-ready', onBridgeReady);
    };
  }, [initialBridge]);

  useEffect(() => {
    if (!hasCapability) return;
    void refreshForwards();
    return subscribePortForwardsChanged((items) => {
      setForwards(items);
    });
  }, [hasCapability, refreshForwards]);

  useEffect(() => {
    if (!open) return;
    void refreshForwards();
    void refreshListening();
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open, refreshForwards, refreshListening]);

  const currentServerForwards = useMemo(
    () => forwards.filter((f) => f.serverId === activeServerId),
    [forwards, activeServerId],
  );

  const otherServerForwards = useMemo(
    () => forwards.filter((f) => f.serverId !== activeServerId),
    [forwards, activeServerId],
  );

  const otherServersGrouped = useMemo(() => {
    const map = new Map<string, { serverId: string; serverName: string; items: PortForwardItem[] }>();
    for (const item of otherServerForwards) {
      const existing = map.get(item.serverId);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(item.serverId, {
          serverId: item.serverId,
          serverName: item.serverName || item.serverId,
          items: [item],
        });
      }
    }
    return [...map.values()];
  }, [otherServerForwards]);

  const forwardedTargetKeys = useMemo(
    () => new Set(currentServerForwards.map((f) => `${f.targetMachine}:${f.targetPort}`)),
    [currentServerForwards],
  );

  useEffect(() => {
    if (!open) setShowForwardTip(false);
  }, [open]);

  // Progressive disclosure (ADR-0014 D5 & Phase 2): hidden outside Desktop, and hidden on local Server
  // unless remote Execution Machines or background forwards exist.
  if (!hasCapability) return null;
  if (!canForwardOnCurrentServer && otherServerForwards.length === 0) return null;

  const hasAnyError = forwards.some((f) => f.status === 'auth_error' || f.status === 'error');
  const hasAnyActive = forwards.length > 0;

  const handleOpenUrl = async (localPort: number) => {
    const url = buildLocalhostForwardUrl(localPort);
    try {
      await invokeLocalOpenUrl(url);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleCopyUrl = async (item: PortForwardItem) => {
    const url = buildLocalhostForwardUrl(item.localPort);
    let ok = await invokeLocalClipboardWrite(url);
    if (!ok) {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(url);
          ok = true;
        }
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((curr) => (curr === item.id ? null : curr)), 1400);
    } else {
      setFormError(tr('复制地址失败，请手动复制'));
    }
  };

  const showLinkShortcut = () => {
    if (hasSeenHint('ports')) return;
    rememberHint('ports');
    setShowForwardTip(true);
  };

  const handleAddForward = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const rawTarget = targetPortDraft.trim();
    if (!/^\d+$/.test(rawTarget)) {
      setFormError(tr('请输入有效的远端端口（1–65535 整数）'));
      return;
    }
    const parsedTarget = Number.parseInt(rawTarget, 10);
    if (!Number.isInteger(parsedTarget) || parsedTarget < 1 || parsedTarget > 65535) {
      setFormError(tr('请输入有效的远端端口（1–65535）'));
      return;
    }
    let parsedLocal: number | undefined;
    const rawLocal = localPortDraft.trim();
    if (rawLocal) {
      if (!/^\d+$/.test(rawLocal)) {
        setFormError(tr('请输入有效的本地端口（1–65535 整数）'));
        return;
      }
      const n = Number.parseInt(rawLocal, 10);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        setFormError(tr('请输入有效的本地端口（1–65535）'));
        return;
      }
      parsedLocal = n;
    }
    setSubmitting(true);
    try {
      await invokeStartPortForward({
        serverId: activeServerId,
        targetPort: parsedTarget,
        localPort: parsedLocal,
        label: labelDraft.trim() || undefined,
        targetMachine: effectiveMachine,
      });
      showLinkShortcut();
      setTargetPortDraft('');
      setLocalPortDraft('');
      setLabelDraft('');
      await refreshForwards();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickForward = async (portInfo: ListeningPortInfo) => {
    setFormError(null);
    setSubmitting(true);
    try {
      await invokeStartPortForward({
        serverId: activeServerId,
        targetPort: portInfo.port,
        label: portInfo.processName !== 'unknown' ? portInfo.processName : undefined,
        targetMachine: portInfo.machine || effectiveMachine,
      });
      showLinkShortcut();
      await refreshForwards();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStopOne = async (id: string) => {
    try {
      await invokeStopPortForward(id);
      await refreshForwards();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopServerAll = async (serverId: string) => {
    try {
      await invokeStopServerPortForwards(serverId);
      await refreshForwards();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={tr('管理远端端口转发（本机仅监听回环）')}
        className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:text-primary transition-colors cursor-pointer ${
          hasAnyError
            ? 'text-rose-600 dark:text-rose-400'
            : hasAnyActive
              ? 'text-primary font-medium'
              : 'text-secondary'
        }`}
      >
        <Network className="h-3 w-3" />
        <span>{tr('端口')}</span>
        {currentServerForwards.length > 0 && (
          <span className="rounded bg-emerald-500/15 px-1 font-mono-code text-[11px] text-emerald-600 dark:text-emerald-400">
            {currentServerForwards.length}
          </span>
        )}
        {otherServerForwards.length > 0 && (
          <span className="rounded bg-amber-500/15 px-1 font-mono-code text-[10.5px] text-amber-700 dark:text-amber-300">
            +{otherServerForwards.length} {tr('后台')}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute left-0 bottom-full mb-2 z-50 w-[390px] max-w-[calc(100vw-2rem)] rounded-xl border border-strong bg-surface p-3 shadow-xl text-[12px] space-y-3 select-text">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-semibold text-primary">
              <Network className="h-3.5 w-3.5 text-sky-500" />
              <span>{tr('端口转发')}</span>
              {isRemoteServer && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-500">
                  {activeServerName}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {canForwardOnCurrentServer && liveMode && (
                <button
                  type="button"
                  onClick={() => {
                    void refreshForwards();
                    void refreshListening();
                  }}
                  title={tr('刷新转发状态与远端监听端口')}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingListening ? 'animate-spin' : ''}`} />
                  {tr('刷新')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md p-0.5 text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                aria-label={tr('关闭端口转发面板')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {formError && (
            <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span className="break-words">{formError}</span>
            </div>
          )}

          {/* Section 1: Current Server / Execution Machine forwards + Manual Add */}
          {canForwardOnCurrentServer && (
            <div className="space-y-2">
              {(selectableMachines.length > 1 || effectiveMachine !== 'local') && (
                <div className="flex items-center gap-1 flex-wrap">
                  <span className="text-[10.5px] text-muted mr-0.5">{tr('目标机:')}</span>
                  {selectableMachines.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSelectedMachine(m.id)}
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                        effectiveMachine === m.id
                          ? 'bg-sky-500/20 text-sky-500 border border-sky-500/35'
                          : 'border border-hairline bg-rail text-secondary hover:text-primary'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
              <form onSubmit={handleAddForward} className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={targetPortDraft}
                    onChange={(e) => setTargetPortDraft(e.target.value)}
                    placeholder={tr('远端端口，如 5173')}
                    className="flex-1 rounded-lg border border-hairline bg-rail px-2.5 py-1.5 font-mono-code text-[11.5px] text-primary focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="rounded-lg border border-hairline bg-rail px-2 py-1.5 text-[11px] text-secondary hover:text-primary cursor-pointer shrink-0"
                  >
                    {showAdvanced ? tr('收起') : tr('高级')}
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !targetPortDraft.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Plus className="h-3 w-3" />
                    {tr('转发')}
                  </button>
                </div>
                {showAdvanced && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={localPortDraft}
                      onChange={(e) => setLocalPortDraft(e.target.value)}
                      placeholder={tr('本机端口（默认同号）')}
                      className="rounded-lg border border-hairline bg-rail px-2 py-1 font-mono-code text-[11px] text-primary focus:border-accent focus:outline-none"
                    />
                    <input
                      type="text"
                      value={labelDraft}
                      onChange={(e) => setLabelDraft(e.target.value)}
                      placeholder={tr('备注（如 Vite）')}
                      className="rounded-lg border border-hairline bg-rail px-2 py-1 text-[11px] text-primary focus:border-accent focus:outline-none"
                    />
                  </div>
                )}
              </form>

              {showForwardTip && !formError && (
                <div className="flex items-center gap-2 rounded-lg bg-accent-soft px-2.5 py-2 text-xs text-secondary">
                  <span>{tr('按住 {0} 点击远端终端的 localhost 链接，也能直接转发并打开。', isMacPlatform() ? '⌘' : 'Ctrl')}</span>
                  <button type="button" aria-label={tr('关闭提示')} className="ml-auto cursor-pointer rounded p-1 hover:bg-elevated" onClick={() => setShowForwardTip(false)}>
                    <X className="size-3.5" />
                  </button>
                </div>
              )}
              {currentServerForwards.length === 0 ? (
                <div className="rounded-lg border border-dashed border-hairline bg-rail/50 px-2.5 py-2 text-[11px] text-muted">
                  {tr('当前 Server 暂无活跃转发。输入远端端口或从下方监听列表一键开启。')}
                </div>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                  {currentServerForwards.map((item) => (
                    <ForwardRow
                      key={item.id}
                      item={item}
                      copied={copiedId === item.id}
                      onOpen={() => void handleOpenUrl(item.localPort)}
                      onCopy={() => void handleCopyUrl(item)}
                      onStop={() => void handleStopOne(item.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Section 2: Remote Listening Ports Discovery */}
          {canForwardOnCurrentServer && liveMode && (
            <div className="space-y-1.5 border-t border-hairline pt-2.5">
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Radio className="h-3 w-3" />
                  {effectiveMachine === 'local'
                    ? tr('远端正在监听的回环端口')
                    : tr('{0} 正在监听的回环端口', effectiveMachine)}
                </span>
                <span className="font-mono-code text-[10.5px]">
                  {loadingListening ? tr('扫描中…') : tr('{0} 个', listeningPorts.length)}
                </span>
              </div>
              {!listeningSupported ? (
                <div className="text-[11px] text-muted">{tr('当前远端环境不支持自动扫描，请手动输入端口。')}</div>
              ) : listeningPorts.length === 0 ? (
                <div className="text-[11px] text-muted">
                  {loadingListening ? tr('正在扫描远端监听端口…') : tr('未发现其他回环监听服务')}
                </div>
              ) : (
                <div className="space-y-1 max-h-32 overflow-y-auto pr-0.5">
                  {listeningPorts.map((p) => {
                    const alreadyForwarded = forwardedTargetKeys.has(
                      `${p.machine || effectiveMachine}:${p.port}`,
                    );
                    return (
                      <div
                        key={p.port}
                        className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-rail/60 px-2.5 py-1.5"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono-code font-medium text-primary">:{p.port}</span>
                          <span className="truncate text-[11px] text-secondary">{p.processName}</span>
                        </div>
                        {alreadyForwarded ? (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10.5px] text-emerald-600 dark:text-emerald-400">
                            {tr('已转发')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleQuickForward(p)}
                            className="shrink-0 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                          >
                            {tr('一键转发')}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Section 3: Background forwards owned by OTHER Servers (Anti-confusion visibility) */}
          {otherServersGrouped.length > 0 && (
            <div className="space-y-2 border-t border-hairline pt-2.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <span className="inline-flex items-center gap-1">
                  <Server className="h-3 w-3" />
                  {tr('其他 Server 后台保持中的转发')}
                </span>
                <span className="font-mono-code text-[10.5px]">{otherServerForwards.length} {tr('条')}</span>
              </div>
              <div className="space-y-2 max-h-40 overflow-y-auto pr-0.5">
                {otherServersGrouped.map((group) => (
                  <div key={group.serverId} className="space-y-1">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="font-medium text-secondary">{group.serverName}</span>
                      <button
                        type="button"
                        onClick={() => void handleStopServerAll(group.serverId)}
                        className="text-rose-500 hover:underline cursor-pointer"
                      >
                        {tr('停止全部')}
                      </button>
                    </div>
                    {group.items.map((item) => (
                      <ForwardRow
                        key={item.id}
                        item={item}
                        copied={copiedId === item.id}
                        onOpen={() => void handleOpenUrl(item.localPort)}
                        onCopy={() => handleCopyUrl(item)}
                        onStop={() => void handleStopOne(item.id)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-hairline pt-2 text-[10.5px] text-muted leading-relaxed">
            {tr('仅监听本机回环（')}<span className="font-mono-code">localhost</span>{tr('），不对外网暴露；退出 Muho 后自动释放。')}
          </div>
        </div>
      )}
    </div>
  );
};

interface ForwardRowProps {
  item: PortForwardItem;
  copied: boolean;
  onOpen: () => void;
  onCopy: () => void;
  onStop: () => void;
}

const ForwardRow: React.FC<ForwardRowProps> = ({ item, copied, onOpen, onCopy, onStop }) => {
  return (
    <div className="rounded-lg border border-hairline bg-rail px-2.5 py-1.5 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${getStatusDotClass(item.status)}`}
            title={item.lastError || getStatusLabel(item.status)}
          />
          <span className="font-mono-code text-[11.5px] text-primary truncate">
            {item.targetMachine !== 'local' ? `${item.targetMachine}:` : ':'}
            {item.targetPort} → localhost:{item.localPort}
          </span>
          {item.label && (
            <span className="truncate rounded bg-surface px-1 py-0.5 text-[10px] text-secondary">
              {item.label}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpen}
            title={tr('在浏览器打开 http://localhost:{0}', item.localPort)}
            className="rounded p-1 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <ExternalLink className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={onCopy}
            title={tr('复制本机访问地址')}
            className="rounded p-1 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-500" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            onClick={onStop}
            title={tr('停止该端口转发')}
            className="rounded p-1 text-secondary hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
          </button>
        </div>
      </div>

      {(item.conflictReason || item.lastError || item.activeConnections > 0) && (
        <div className="flex items-center justify-between gap-2 text-[10.5px]">
          <span
            className={`truncate ${
              item.status === 'auth_error' || item.status === 'error'
                ? 'text-rose-500'
                : item.conflictReason || item.status === 'waiting'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-muted'
            }`}
            title={item.lastError || item.conflictReason || undefined}
          >
            {item.lastError || item.conflictReason || getStatusLabel(item.status)}
          </span>
          {item.activeConnections > 0 && (
            <span className="shrink-0 font-mono-code text-[10px] text-muted">
              {item.activeConnections} conn
            </span>
          )}
        </div>
      )}
    </div>
  );
};
