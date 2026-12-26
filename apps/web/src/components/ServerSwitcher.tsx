import { tr } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ExternalLink,
  Laptop,
  Link2,
  Plus,
  RotateCcw,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  DesktopBridgeInfo,
  invokeAddServerPair,
  invokeAddServerSsh,
  invokeListServers,
  invokeOpenServerWindow,
  invokeRemoveServer,
  invokeSwitchServer,
  isTauriDesktop,
  ServerProfileConfig,
} from '../utils/desktopBridge';

function serverName(server: ServerProfileConfig): string {
  if (server.id === 'local' && (server.name === '本机 (Local)' || server.name === 'Local')) {
    return tr('本机');
  }
  return server.name;
}

interface ServerSwitcherProps {
  bridge: DesktopBridgeInfo | null;
  serverDisplayName?: string | null;
  restartingServer?: boolean;
  onRestartServer?: () => Promise<void> | void;
  onNotify?: (title: string, message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

export const ServerSwitcher: React.FC<ServerSwitcherProps> = ({
  bridge,
  serverDisplayName,
  restartingServer = false,
  onRestartServer,
  onNotify,
}) => {
  const [open, setOpen] = useState(false);
  const [servers, setServers] = useState<ServerProfileConfig[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [addMode, setAddMode] = useState<'ssh' | 'pair'>('ssh');
  const [formId, setFormId] = useState('');
  const [formName, setFormName] = useState('');
  const [formSshHost, setFormSshHost] = useState('');
  const [formRemotePort, setFormRemotePort] = useState('3721');
  const [formPairUri, setFormPairUri] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [switchingLabel, setSwitchingLabel] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const inDesktop = isTauriDesktop();
  const activeId = bridge?.activeServerId ?? 'local';
  const activeLabel =
    bridge?.isRemoteServer
      ? bridge.activeServerName || serverDisplayName || activeId
      : tr('本机');

  const loadServers = async () => {
    try {
      const cfg = await invokeListServers();
      if (cfg?.servers) setServers(cfg.servers);
    } catch {
      // Ignore outside Tauri
    }
  };

  useEffect(() => {
    if (!inDesktop) return;
    void loadServers();
  }, [inDesktop, bridge?.activeServerId]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  if (!inDesktop) return null;

  const handleSwitch = async (serverId: string) => {
    setOpen(false);
    if (serverId === activeId) return;
    const target = servers.find((s) => s.id === serverId);
    setSwitchingLabel(target ? serverName(target) || serverId : serverId);
    try {
      await invokeSwitchServer(serverId);
    } catch (err) {
      setSwitchingLabel(null);
      onNotify?.(tr('切换 Server 失败'), err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleOpenNewWindow = async (serverId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setOpen(false);
    try {
      await invokeOpenServerWindow(serverId);
    } catch (err) {
      onNotify?.(tr('打开新窗口失败'), err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRemove = async (serverId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const next = await invokeRemoveServer(serverId);
      setServers(next.servers);
      onNotify?.(tr('已移除 Server'), tr('已从本机移除远端配置 "{0}"', serverId), 'info');
    } catch (err) {
      onNotify?.(tr('移除失败'), err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const id = formId.trim();
    if (!id || id === 'local') {
      setFormError(tr('请输入有效的 Server ID（字母/数字/._-，不能为 local）'));
      return;
    }
    setSubmitting(true);
    try {
      if (addMode === 'ssh') {
        if (!formSshHost.trim()) {
          setFormError(tr('请输入 SSH 主机名（复用 ~/.ssh/config）'));
          setSubmitting(false);
          return;
        }
        await invokeAddServerSsh({
          id,
          name: formName.trim() || undefined,
          sshHost: formSshHost.trim(),
          remotePort: Number.parseInt(formRemotePort, 10) || 3721,
          switchNow: true,
        });
      } else {
        if (!formPairUri.trim().startsWith('muho-pair://')) {
          setFormError(tr('请粘贴由远端 `muho server pair` 生成的 muho-pair:// 配对串'));
          setSubmitting(false);
          return;
        }
        await invokeAddServerPair({
          id,
          name: formName.trim() || undefined,
          pairingUri: formPairUri.trim(),
          switchNow: true,
        });
      }
      await loadServers();
      setShowAddModal(false);
      setFormId('');
      setFormName('');
      setFormSshHost('');
      setFormPairUri('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div ref={containerRef} className="relative flex gap-1.5 px-3 pb-2" data-tour="server-switcher">
      <button
        type="button"
        onClick={() => {
          void loadServers();
          setOpen((v) => !v);
        }}
        title={bridge?.isRemoteServer ? tr('当前连接远端 Server：{0}', activeLabel) : tr('切换或连接远端 Muho Server')}
        className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
          bridge?.isRemoteServer
            ? 'border-sky-500/35 bg-sky-500/10 text-primary hover:bg-sky-500/15'
            : 'border-hairline bg-surface/60 text-secondary hover:bg-elevated hover:text-primary'
        }`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {bridge?.isRemoteServer ? (
            <Server className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          ) : (
            <Laptop className="h-3.5 w-3.5 shrink-0 text-muted" />
          )}
          <span className="truncate font-medium">{activeLabel}</span>
          {bridge?.isRemoteServer && (
            <span className="shrink-0 rounded bg-sky-500/20 px-1 py-0.5 text-[10px] font-medium text-sky-400">
              {bridge.activeServerMode === 'ssh-tunnel' ? 'SSH' : 'Direct'}
            </span>
          )}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
      </button>

      {!bridge?.isRemoteServer && (
        <button
          type="button"
          title={tr('通过 SSH 连接远端 Muho Server')}
          onClick={() => {
            setOpen(false);
            setFormError(null);
            setAddMode('ssh');
            setShowAddModal(true);
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-hairline px-2 text-[12px] font-medium text-accent hover:bg-elevated cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          {tr('连接 SSH')}
        </button>
      )}

      {open && (
        <div className="muho-popover absolute left-3 right-3 top-[calc(100%-2px)] z-50 rounded-xl border border-hairline bg-surface p-1.5 shadow-xl">
          <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-muted">
            Muho Servers
          </div>
          <div className="max-h-60 space-y-0.5 overflow-y-auto">
            {servers.map((srv) => {
              const isActive = srv.id === activeId;
              const via =
                srv.kind === 'local'
                  ? 'Local'
                  : srv.transport?.mode === 'ssh-tunnel'
                    ? `SSH · ${srv.transport.ssh_host}`
                    : 'Direct';
              return (
                <div
                  key={srv.id}
                  onClick={() => void handleSwitch(srv.id)}
                  className={`group flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-[12px] cursor-pointer ${
                    isActive ? 'bg-elevated text-primary' : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isActive ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    ) : (
                      <span className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-medium">{serverName(srv)}</div>
                      <div className="truncate text-[10.5px] text-muted">{via}</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => void handleOpenNewWindow(srv.id, e)}
                      title={tr('在新窗口打开此 Server')}
                      className="rounded p-1 text-muted hover:bg-surface hover:text-primary cursor-pointer"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </button>
                    {srv.kind !== 'local' && (
                      <button
                        type="button"
                        onClick={(e) => void handleRemove(srv.id, e)}
                        title={tr('移除此远端 Server 配置')}
                        className="rounded p-1 text-muted hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-1 space-y-0.5 border-t border-hairline pt-1">
            {onRestartServer && (
              <button
                type="button"
                disabled={restartingServer}
                onClick={() => {
                  setOpen(false);
                  void onRestartServer();
                }}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${restartingServer ? 'animate-spin' : ''}`} />
                <span className="truncate">
                  {restartingServer ? tr('正在重启 Server…') : tr('重启当前 Server（{0}）', activeLabel)}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setFormError(null);
                setShowAddModal(true);
              }}
              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('连接远端 Muho Server…')}</span>
            </button>
          </div>
        </div>
      )}

      {showAddModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-[15px] font-semibold text-primary">{tr('连接远端 Muho Server')}</div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-lg bg-elevated p-1 text-[12px]">
              <button
                type="button"
                onClick={() => setAddMode('ssh')}
                className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium cursor-pointer ${
                  addMode === 'ssh' ? 'bg-surface text-primary shadow-xs' : 'text-muted hover:text-primary'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                <span>{tr('SSH 隧道（推荐）')}</span>
              </button>
              <button
                type="button"
                onClick={() => setAddMode('pair')}
                className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium cursor-pointer ${
                  addMode === 'pair' ? 'bg-surface text-primary shadow-xs' : 'text-muted hover:text-primary'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>{tr('Direct 配对串')}</span>
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitAdd(e)} className="space-y-3 text-[12.5px]">
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className="mb-1 block text-[11.5px] text-secondary">Server ID</span>
                  <input
                    type="text"
                    value={formId}
                    onChange={(e) => setFormId(e.target.value)}
                    placeholder="mac-mini"
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-primary outline-none focus:border-accent"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11.5px] text-secondary">{tr('显示名称（可选）')}</span>
                  <input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder={tr('家里 Mac Mini')}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-primary outline-none focus:border-accent"
                  />
                </label>
              </div>

              {addMode === 'ssh' ? (
                <div className="grid grid-cols-3 gap-2.5">
                  <p className="col-span-3 text-[12px] text-secondary">
                    {tr('先在远端启动 Muho Server，再填入本机 SSH 配置中的主机别名或 user@host。')}
                  </p>
                  <label className="col-span-2 block">
                    <span className="mb-1 block text-[11.5px] text-secondary">{tr('SSH 主机名')}</span>
                    <input
                      type="text"
                      value={formSshHost}
                      onChange={(e) => setFormSshHost(e.target.value)}
                      placeholder={tr('mac-mini 或 user@host')}
                      className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-primary outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11.5px] text-secondary">{tr('远端端口')}</span>
                    <input
                      type="number"
                      value={formRemotePort}
                      onChange={(e) => setFormRemotePort(e.target.value)}
                      className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-primary outline-none focus:border-accent"
                    />
                  </label>
                </div>
              ) : (
                <label className="block">
                  <span className="mb-1 block text-[11.5px] text-secondary">
                    {tr('一次性配对串（在远端运行')} <code className="font-mono">muho server pair</code> {tr('生成）')}
                  </span>
                  <textarea
                    rows={3}
                    value={formPairUri}
                    onChange={(e) => setFormPairUri(e.target.value)}
                    placeholder="muho-pair://..."
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-[11.5px] text-primary outline-none focus:border-accent"
                  />
                </label>
              )}

              {formError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-400">
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
                >
                  {tr('取消')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-accent px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? tr('正在配对并连接…') : tr('配对并切换')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {switchingLabel && (
        <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-canvas/95 backdrop-blur-sm text-primary select-none">
          <div data-tauri-drag-region className="fixed inset-x-0 top-0 h-9" />
          <img
            src="/muho-mark.svg"
            alt="Muho"
            className="h-[52px] w-[52px] rounded-[14px] shadow-md"
            draggable={false}
          />
          <div className="text-[20px] font-bold tracking-[0.08em] text-primary">MUHO</div>
          <div className="inline-flex items-center gap-2 text-[13px] text-muted">
            <span className="h-3.5 w-3.5 rounded-full border-2 border-strong border-t-primary animate-spin" />
            <span>{tr('正在切换至')} {switchingLabel}…</span>
          </div>
        </div>
      )}
    </div>
  );
};
