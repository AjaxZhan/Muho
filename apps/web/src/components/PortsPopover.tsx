import { getLocale, tr } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Network,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { Select, SelectOption } from './Select';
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
  invokeSetPortForwardAutoStart,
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

const NOTE_PREFIX = 'muho_port_note_v1:';
const NOTE_LIMIT = 80;
const iconButton =
  'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary disabled:opacity-40';
const inputClass =
  'h-9 min-w-0 rounded-lg border border-hairline bg-rail px-2.5 text-[12px] text-primary outline-none focus:border-accent';

function noteKey(server: string, machine: string, port: number) {
  return NOTE_PREFIX + JSON.stringify([server, machine, port]);
}

function readNotes() {
  const notes = new Map<string, string>();
  try {
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(NOTE_PREFIX)) notes.set(key, storage.getItem(key) ?? '');
    }
  } catch {
    // Restricted WebViews can still use in-memory notes.
  }
  return notes;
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
  const [autoStart, setAutoStart] = useState(false);
  const [notes, setNotes] = useState(() => new Map<string, string>());
  const [submitting, setSubmitting] = useState(false);
  const [showForwardTip, setShowForwardTip] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const listeningSeqRef = useRef(0);

  const hasCapability = Boolean(bridge?.capabilities?.includes('port_forwarding'));
  const supportsAutoStart = Boolean(bridge?.capabilities?.includes('port_forward_auto_start'));
  const activeServerId = bridge?.activeServerId ?? 'local';
  const activeServerName = bridge?.activeServerName || activeServerId;
  const isRemoteServer = Boolean(bridge?.isRemoteServer);

  const selectableMachines = useMemo(() => {
    const list: Array<{ id: string; label: string }> = [];
    if (isRemoteServer) {
      list.push({ id: 'local', label: activeServerName });
    }
    for (const m of machines ?? []) {
      if (!m || !m.name || m.name === 'local') continue;
      if (m.state === 'connected' && !m.via && Boolean(m.target || m.host)) {
        list.push({ id: m.name, label: m.name });
      }
    }
    return list;
  }, [isRemoteServer, activeServerName, machines]);

  const [selectedMachine, setSelectedMachine] = useState<string>(() =>
    isRemoteServer ? 'local' : (selectableMachines[0]?.id ?? 'local'),
  );

  // Derive effectiveMachine synchronously so render/submit never uses a stale machine ID (ADR-0014 P1-5)
  const target = selectableMachines.find((machine) => machine.id === selectedMachine) ?? selectableMachines[0];
  const effectiveMachine = target?.id ?? 'local';
  const canForwardOnCurrentServer = Boolean(target);

  useEffect(() => {
    if (!hasCapability) return;
    setNotes(readNotes());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(NOTE_PREFIX)) setNotes(readNotes());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [hasCapability]);

  const saveNote = (key: string, note: string) => {
    const trimmed = note.trim();
    setNotes((current) => new Map(current).set(key, trimmed));
    try {
      // An explicit empty value also masks the original label of a running forward.
      window.localStorage.setItem(key, trimmed);
    } catch {
      setFormError(tr('备注仅在当前窗口生效'));
    }
  };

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
    setListeningSupported(true);
    setLoadingListening(true);
    try {
      const res = await daemonApi.listListeningPorts(effectiveMachine);
      if (listeningSeqRef.current !== seq) return;
      setListeningSupported(res.supported);
      setListeningPorts(res.ports);
    } catch {
      if (listeningSeqRef.current !== seq) return;
      setListeningSupported(false);
      setListeningPorts([]);
    } finally {
      if (listeningSeqRef.current === seq) {
        setLoadingListening(false);
      }
    }
  }, [canForwardOnCurrentServer, liveMode, effectiveMachine, activeServerId]);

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
      const targetEl = e.target as Element | null;
      if (targetEl?.closest?.('[data-muho-select-menu]')) return;
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => {
      listeningSeqRef.current++;
      document.removeEventListener('mousedown', onDocClick);
    };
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

  const availablePorts = useMemo(() => {
    const forwarded = new Set(
      currentServerForwards
        .filter((item) => item.targetMachine === effectiveMachine)
        .map((item) => item.targetPort),
    );
    return listeningPorts.filter((port) => !forwarded.has(port.port));
  }, [listeningPorts, currentServerForwards, effectiveMachine]);

  useEffect(() => {
    setTargetPortDraft('');
    setLocalPortDraft('');
    setLabelDraft('');
    setShowAdvanced(false);
    setAutoStart(false);
    setFormError(null);
  }, [activeServerId, effectiveMachine]);

  useEffect(() => {
    if (!open) setShowForwardTip(false);
  }, [open]);

  // Progressive disclosure (ADR-0014 D5 & Phase 2): hidden outside Desktop, and hidden on local Server
  // unless remote Execution Machines or background forwards exist.
  if (!hasCapability) return null;
  if (!canForwardOnCurrentServer && forwards.length === 0) return null;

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
    if (submitting) return;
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
      const key = noteKey(activeServerId, effectiveMachine, parsedTarget);
      const note = labelDraft.trim();
      await invokeStartPortForward({
        serverId: activeServerId,
        targetPort: parsedTarget,
        localPort: parsedLocal,
        autoStart: supportsAutoStart && autoStart,
        label: note || notes.get(key) || undefined,
        targetMachine: effectiveMachine,
      });
      if (note) saveNote(key, note);
      showLinkShortcut();
      setTargetPortDraft('');
      setLocalPortDraft('');
      setLabelDraft('');
      setShowAdvanced(false);
      setAutoStart(false);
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
        targetMachine: effectiveMachine,
      });
      showLinkShortcut();
      await refreshForwards();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleAutoStart = async (item: PortForwardItem) => {
    setFormError(null);
    setSubmitting(true);
    try {
      await invokeSetPortForwardAutoStart(item.id, !item.autoStart);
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

  const machineSelectOptions = useMemo<SelectOption[]>(
    () =>
      selectableMachines.map((m) => ({
        value: m.id,
        label: m.label,
        dotClass: 'bg-emerald-500',
        meta: m.id === 'local' ? tr('本机') : tr('在线'),
      })),
    [getLocale(), selectableMachines],
  );

  const renderForward = (item: PortForwardItem) => {
    const key = noteKey(item.serverId, item.targetMachine, item.targetPort);
    const onSelectedMachine = item.serverId === activeServerId && item.targetMachine === effectiveMachine;
    const processName = onSelectedMachine
      ? listeningPorts.find((port) => port.port === item.targetPort)?.processName
      : undefined;
    return (
      <ForwardRow
        key={item.id}
        item={item}
        serverName={item.serverId === activeServerId && effectiveMachine !== 'local' ? activeServerName : ''}
        processName={processName === 'unknown' ? undefined : processName}
        note={notes.get(key)}
        onSave={(note) => saveNote(key, note)}
        copied={copiedId === item.id}
        onOpen={() => void handleOpenUrl(item.localPort)}
        onCopy={() => void handleCopyUrl(item)}
        onToggleAutoStart={supportsAutoStart ? () => void handleToggleAutoStart(item) : undefined}
        submitting={submitting}
        onStop={() => void handleStopOne(item.id)}
      />
    );
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={tr('管理远端端口转发（本机仅监听回环）')}
        className={`status-control inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:text-primary transition-colors cursor-pointer ${
          hasAnyError
            ? 'text-rose-600 dark:text-rose-400'
            : hasAnyActive
              ? 'text-primary font-medium'
              : 'text-secondary'
        }`}
      >
        <Network className="h-3 w-3" />
        <span className="port-label">{tr('端口')}</span>
        {currentServerForwards.length > 0 && (
          <span className="toolbar-count rounded bg-emerald-500/15 px-1 font-mono-code text-[11px] text-emerald-600 dark:text-emerald-400">
            {currentServerForwards.length}
          </span>
        )}
        {otherServerForwards.length > 0 && (
          <span className="toolbar-count status-background rounded bg-amber-500/15 px-1 font-mono-code text-[10.5px] text-amber-700 dark:text-amber-300">
            +{otherServerForwards.length} {tr('后台')}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={tr('端口转发')}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setOpen(false);
            }
          }}
          className="muho-popover absolute bottom-full left-0 z-50 mb-2 max-h-[calc(100dvh-4rem)] w-[388px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-strong bg-surface text-[12px] shadow-xl select-text max-sm:fixed max-sm:bottom-9 max-sm:left-4"
        >
          <div className="flex items-center gap-2 px-3 pt-3 pb-2.5">
            <h2 className="flex shrink-0 items-center gap-1.5 font-semibold text-primary" title={tr('仅本机可访问，退出 Muho 后停止转发')}>
              <Network className="size-4 text-sky-500" />
              {tr('端口转发')}
            </h2>
            {target && (
              selectableMachines.length > 1 ? (
                <Select
                  size="xs"
                  searchable
                  ariaLabel={tr('目标机')}
                  value={effectiveMachine}
                  disabled={submitting}
                  options={machineSelectOptions}
                  onChange={setSelectedMachine}
                  minMenuWidth={200}
                  className="max-w-[170px] border-transparent bg-accent-soft text-[11.5px] font-medium text-secondary hover:text-primary"
                />
              ) : (
                <span className="flex min-w-0 items-center gap-1 rounded-md bg-accent-soft px-2 py-1 text-[11.5px] font-medium text-secondary">
                  <span className="truncate" title={target.label}>{target.label}</span>
                </span>
              )
            )}
            <div className="ml-auto flex items-center gap-0.5">
              {canForwardOnCurrentServer && liveMode && (
                <button
                  type="button"
                  onClick={() => {
                    void refreshForwards();
                    void refreshListening();
                  }}
                  title={tr('刷新转发状态与远端监听端口')}
                  aria-label={tr('刷新')}
                  className={iconButton}
                >
                  <RefreshCw className={`size-3.5 ${loadingListening ? 'animate-spin' : ''}`} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={iconButton}
                aria-label={tr('关闭端口转发面板')}
              >
                <X className="size-4" />
              </button>
            </div>
          </div>

          {canForwardOnCurrentServer && (
            <form onSubmit={handleAddForward} className="space-y-1.5 px-3 pb-3">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={submitting}
                  value={targetPortDraft}
                  onChange={(event) => {
                    setTargetPortDraft(event.target.value);
                    if (!event.target.value) setAutoStart(false);
                  }}
                  aria-label={tr('远端端口')}
                  placeholder={tr('远端端口')}
                  className={`${inputClass} w-[92px]`}
                />
                <input
                  type="text"
                  maxLength={NOTE_LIMIT}
                  disabled={submitting}
                  value={labelDraft}
                  onChange={(event) => setLabelDraft(event.target.value)}
                  placeholder={notes.get(noteKey(activeServerId, effectiveMachine, Number(targetPortDraft))) || tr('备注（可选）')}
                  aria-label={tr('端口备注')}
                  className={`${inputClass} flex-1`}
                />
                <button
                  type="button"
                  aria-expanded={showAdvanced}
                  disabled={submitting}
                  title={tr('端口高级设置')}
                  aria-label={tr('端口高级设置')}
                  onClick={() => setShowAdvanced((value) => !value)}
                  className={`${iconButton} ${showAdvanced || autoStart || localPortDraft ? 'bg-accent-soft text-primary' : ''}`}
                >
                  <SlidersHorizontal className="size-4" />
                </button>
                <button
                  type="submit"
                  disabled={submitting || !targetPortDraft.trim()}
                  className="toolbar-primary h-9 shrink-0 cursor-pointer rounded-lg bg-accent px-3 font-medium hover:opacity-90 disabled:cursor-default disabled:opacity-45"
                >
                  {tr('转发')}
                </button>
              </div>
              {showAdvanced && (
                <div className="flex items-center gap-3">
                  <input
                    type="text"
                    inputMode="numeric"
                    disabled={submitting}
                    value={localPortDraft}
                    onChange={(event) => setLocalPortDraft(event.target.value)}
                    placeholder={tr('本机端口（默认同号）')}
                    aria-label={tr('本机端口（默认同号）')}
                    className={`${inputClass} flex-1`}
                  />
                  {supportsAutoStart && (
                    <label className="flex shrink-0 cursor-pointer items-center gap-2 text-secondary">
                      {tr('启动时自动转发')}
                      <input
                        type="checkbox"
                        role="switch"
                        checked={autoStart}
                        disabled={submitting}
                        onChange={(event) => setAutoStart(event.target.checked)}
                        className="h-5 w-9 cursor-pointer appearance-none rounded-full bg-zinc-400/60 p-0.5 after:block after:size-4 after:rounded-full after:bg-white after:shadow-sm after:transition-transform checked:bg-accent checked:after:translate-x-4 checked:after:bg-[var(--accent-fg)] disabled:opacity-45"
                      />
                    </label>
                  )}
                </div>
              )}
            </form>
          )}

          {formError && (
            <div role="alert" className="mx-3 mb-2 flex items-start gap-1.5 rounded-lg bg-rose-500/10 px-2 py-1.5 text-[11.5px] text-rose-600 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{formError}</span>
            </div>
          )}
          {showForwardTip && !formError && (
            <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-accent-soft px-2 py-1 text-[11.5px] text-secondary">
              <span>{tr('按住 {0} 点击终端里的 localhost 链接即可转发', isMacPlatform() ? '⌘' : 'Ctrl')}</span>
              <button type="button" aria-label={tr('关闭提示')} className={`${iconButton} ml-auto`} onClick={() => setShowForwardTip(false)}>
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {currentServerForwards.length > 0 && (
            <section aria-label={tr('已转发')} className="max-h-48 divide-y divide-hairline overflow-y-auto border-t border-hairline bg-rail/60 px-3">
              {currentServerForwards.map(renderForward)}
            </section>
          )}

          {canForwardOnCurrentServer && liveMode && (
            <section className="border-t border-hairline px-3 pt-2 pb-1.5">
              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted">
                {tr('可转发')}
                <span className="font-mono-code">{loadingListening ? tr('扫描中…') : availablePorts.length}</span>
              </div>
              {!loadingListening && !listeningSupported ? (
                <p className="mb-1 text-secondary">{tr('请手动输入远端端口')}</p>
              ) : !loadingListening && !availablePorts.length ? (
                <p className="mb-1 text-secondary">{tr('暂无可转发端口')}</p>
              ) : (
                <div className="max-h-44 overflow-y-auto">
                  {availablePorts.map((port) => {
                    const key = noteKey(activeServerId, effectiveMachine, port.port);
                    return (
                      <div key={key} className="group/available flex min-h-9 items-center gap-2 rounded-md px-1 hover:bg-rail">
                        <span className="w-14 shrink-0 font-mono-code text-primary">:{port.port}</span>
                        <PortNote
                          port={port.port}
                          note={notes.get(key)}
                          fallback={port.processName === 'unknown' ? '' : port.processName}
                          onSave={(note) => saveNote(key, note)}
                        />
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleQuickForward(port)}
                          title={tr('转发端口 {0}', port.port)}
                          aria-label={tr('转发端口 {0}', port.port)}
                          className={`${iconButton} group-has-[form]/available:hidden`}
                        >
                          <Plus className="size-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {otherServersGrouped.length > 0 && (
            <section className="max-h-52 space-y-2 overflow-y-auto border-t border-hairline px-3 py-2">
              <h3 className="flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <Server className="size-3.5" />
                {tr('后台转发')}
              </h3>
              {otherServersGrouped.map((group) => (
                <div key={group.serverId}>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-medium text-secondary">{group.serverName}</span>
                    <button
                      type="button"
                      onClick={() => void handleStopServerAll(group.serverId)}
                      className="shrink-0 cursor-pointer text-rose-500 hover:underline"
                    >
                      {tr('停止全部')}
                    </button>
                  </div>
                  {group.items.map(renderForward)}
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
};

interface PortNoteProps {
  port: number;
  note?: string;
  fallback: string;
  onSave: (note: string) => void;
}

function PortNote({ port, note, fallback, onSave }: PortNoteProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const action = note ? tr('编辑端口 {0} 的备注', port) : tr('为端口 {0} 添加备注', port);
  if (draft === null) {
    return (
      <button
        type="button"
        aria-label={action}
        title={[note, fallback, action].filter(Boolean).join(' · ')}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-0.5 text-left hover:text-primary"
        onClick={() => setDraft(note ?? '')}
      >
        <span className={`truncate ${note ? 'font-medium text-primary' : 'text-secondary'}`}>
          {note || fallback || tr('添加备注')}
        </span>
        <Pencil className="size-3 shrink-0 text-secondary group-[:not(:hover):not(:focus-within)]/available:opacity-0" />
      </button>
    );
  }
  return (
    <form
      className="flex min-w-0 flex-1 items-center"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          setDraft(null);
        }
      }}
    >
      <input
        autoFocus
        value={draft}
        maxLength={NOTE_LIMIT}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={tr('端口备注')}
        aria-label={action}
        className="h-7 min-w-0 flex-1 rounded-md border border-accent bg-surface px-1.5 text-primary outline-none"
      />
      <button type="submit" className={iconButton} aria-label={tr('保存')} title={tr('保存')}>
        <Check className="size-4 text-emerald-600 dark:text-emerald-400" />
      </button>
      <button type="button" className={iconButton} onClick={() => setDraft(null)} aria-label={tr('取消')} title={tr('取消')}>
        <X className="size-3.5" />
      </button>
    </form>
  );
}

interface ForwardRowProps {
  item: PortForwardItem;
  serverName: string;
  processName?: string;
  note?: string;
  onSave: (note: string) => void;
  copied: boolean;
  onOpen: () => void;
  onCopy: () => void;
  onToggleAutoStart?: () => void;
  submitting: boolean;
  onStop: () => void;
}

function ForwardRow({
  item, serverName, processName, note, onSave, copied, onOpen, onCopy, onToggleAutoStart, submitting, onStop,
}: ForwardRowProps) {
  const machine = item.targetMachine === 'local' ? serverName : item.targetMachine;
  const route = `${machine}:${item.targetPort} → localhost:${item.localPort}`;
  const fallback = note === undefined ? item.label || processName : processName;
  const status = getStatusLabel(item.status);
  const warning = item.lastError || item.conflictReason || (item.status === 'active' ? '' : status);
  const failed = item.status === 'auth_error' || item.status === 'error';
  return (
    <div className="group/forward py-2">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span title={status} role="img" aria-label={status} className={`size-2 shrink-0 rounded-full ${getStatusDotClass(item.status)}`} />
            <PortNote port={item.targetPort} note={note} fallback={fallback ?? ''} onSave={onSave} />
            {item.activeConnections > 0 && (
              <span className="shrink-0 text-[10.5px] text-muted group-has-[form]/forward:hidden">{tr('{0} 个连接', item.activeConnections)}</span>
            )}
          </div>
          <div className="ml-4 wrap-anywhere font-mono-code text-[11.5px] text-secondary" title={route}>{route}</div>
        </div>
        <div className="flex shrink-0 gap-0.5 group-has-[form]/forward:hidden">
          {onToggleAutoStart && (
            <button
              type="button"
              onClick={onToggleAutoStart}
              disabled={submitting}
              title={item.autoStart ? tr('取消启动时自动转发') : tr('启动时自动转发')}
              aria-label={tr('启动时自动转发端口 {0}', item.targetPort)}
              aria-pressed={Boolean(item.autoStart)}
              className={`${iconButton} aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-accent`}
            >
              <Pin className={`size-3.5 ${item.autoStart ? 'fill-current' : ''}`} />
            </button>
          )}
          <button type="button" onClick={onOpen} title={tr('在浏览器打开 http://localhost:{0}', item.localPort)} className={iconButton}>
            <ExternalLink className="size-3.5" />
          </button>
          <button type="button" onClick={onCopy} title={tr('复制本机访问地址')} className={iconButton}>
            {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
          </button>
          <button type="button" onClick={onStop} title={item.autoStart ? tr('停止转发并取消自动转发') : tr('停止该端口转发')} className={`${iconButton} hover:bg-rose-500/15 hover:text-rose-500`}>
            <Square className="size-3 fill-current" />
          </button>
        </div>
      </div>
      {warning && (
        <div title={warning} className={`ml-4 truncate text-[11px] ${failed ? 'text-rose-500' : 'text-amber-600 dark:text-amber-400'}`}>
          {warning}
        </div>
      )}
    </div>
  );
}
