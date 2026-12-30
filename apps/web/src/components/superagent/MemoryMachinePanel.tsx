import { useEffect, useRef, useState } from 'react';
import { Check, Download, ExternalLink, LoaderCircle, RefreshCw, Server } from 'lucide-react';
import { daemonApi, type MemoryHost, type MemoryMachine, type MemoryToolRequest } from '../../api/daemonClient';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../../config/harnesses';
import { tr } from '../../i18n';
import { invokeLocalOpenUrl, isTauriDesktop } from '../../utils/desktopBridge';
import { NodeAppIcon } from '../NodeAppIcon';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline px-3 py-2 text-xs hover:bg-elevated disabled:opacity-50';
const primary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-white hover:brightness-105 disabled:opacity-50';
const field = 'w-full min-w-0 rounded-lg border border-hairline bg-surface px-3 py-2 text-primary';
const guide = 'https://docs.openviking.ai/zh/agents/onboarding';
const consoleUrl = 'https://console.volcengine.com/vikingdb/openviking/region%3Aopenviking%2Bcn-beijing';

interface Props {
  machine: string;
  machines: string[];
  state?: MemoryMachine;
  onChange: (machine: string) => void;
  onStatus: (value?: MemoryMachine) => void;
  preferred?: MemoryHost;
  paused?: boolean;
  onConfigure?: () => void;
  onUseMission?: () => void;
  saving?: boolean;
}

function OfficialLink({ url, label }: { url: string; label: string }) {
  return <a href={url} target="_blank" rel="noopener noreferrer"
    className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
    onClick={event => {
      if (isTauriDesktop()) {
        event.preventDefault();
        void invokeLocalOpenUrl(url).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
      }
    }}>{label}<ExternalLink size={12} /></a>;
}

function SetupStep({ done, index, title, children }: {
  done: boolean; index: number; title: string; children: React.ReactNode;
}) {
  return (
    <div className="flex gap-3 py-4">
      <span className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done
        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
        : 'bg-accent-soft text-accent'}`}>
        {done ? <Check size={15} /> : index}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="font-medium leading-6 text-primary">{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function MemoryMachinePanel({ machine, machines, state, onChange, onStatus, preferred, paused, onConfigure, onUseMission, saving }: Props) {
  const [busy, setBusy] = useState<MemoryToolRequest['action'] | 'server' | null>(null);
  const [selected, setSelected] = useState<MemoryHost>();
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<'cloud' | 'custom' | 'local'>('cloud');
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const clients = HARNESS_CLIENTS.filter((client): client is MemoryHost =>
    client !== 'omp' && !!state?.plugins[client] && state.plugins[client] !== 'unavailable',
  );
  const host = [selected, preferred, ...clients].find((id): id is MemoryHost => !!id && clients.includes(id));
  const plugin = host && state?.plugins[host];
  const name = host ? HARNESS_UI_META[host].shortLabel : 'Agent';
  const needsPlugin = plugin === 'missing';
  const installed = plugin === 'enabled' || plugin === 'installed';
  const needsInstall = !state?.hasCli || needsPlugin;
  const ready = installed && state?.hasCli && state.online;
  const pending = !!busy && busy !== 'inspect';
  const states = {
    installed: tr('已安装'), enabled: tr('已启用'), disabled: tr('已禁用'),
    unknown: tr('检测失败'), missing: tr('未安装'), unavailable: tr('未检测到'),
  };

  async function run(request: MemoryToolRequest) {
    const id = ++sequence.current;
    if (request.action === 'inspect') {
      setKey('');
      setEditing(false);
    }
    setBusy(request.action === 'install' && request.target === 'server' ? 'server' : request.action);
    setError('');
    try {
      const next = await daemonApi.openVikingTools(request);
      if (id !== sequence.current) return;
      if (next?.machine !== machine || !next.plugins) throw new Error(tr('请更新 Muho Server 后再配置长期记忆'));
      onStatus(next);
      if (request.action === 'install') {
        if (request.target === 'server') {
          if (!next.hasServer) setError(tr('安装器已退出，仍未检测到组件。请检查执行机环境。'));
          return;
        }
        const confirmed = request.target === 'cli' ||
          ['installed', 'enabled', 'disabled'].includes(next.plugins[request.target] ?? '');
        if (!confirmed || !next.hasCli) setError(tr('安装器已退出，仍未检测到组件。请检查执行机环境。'));
      }
      if (request.action === 'connect' || request.action === 'cloud') {
        setKey('');
        setEndpoint(next.endpoint ?? endpoint);
        setEditing(!next.online);
        if (!next.online) setError(tr('已写入执行机配置，服务暂时不可达。'));
      }
      if (request.action === 'inspect' || (request.action === 'install' && !editing && request.target !== 'server')) {
        setEndpoint(next.endpoint ?? '');
        if (!next.endpoint) setProvider('cloud');
        if (request.action === 'inspect' && next.endpoint) {
          const local = next.endpoint === 'http://127.0.0.1:1933';
          const cloud = next.endpoint === 'https://api.vikingdb.cn-beijing.volces.com/openviking';
          setProvider(local ? (next.hasServer ? 'local' : 'cloud') : cloud ? 'cloud' : 'custom');
        }
      }
    } catch (cause) {
      if (id !== sequence.current) return;
      if (request.action === 'inspect') onStatus(undefined);
      if (request.action === 'install') {
        // The installer may have completed only the CLI or only the plugin.
        const partial = await daemonApi.openVikingTools({ action: 'inspect', machine }).catch(() => undefined);
        if (id !== sequence.current) return;
        if (partial?.machine === machine && partial.plugins) onStatus(partial);
      }
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      if (id === sequence.current) setBusy(null);
    }
  }

  useEffect(() => {
    void run({ action: 'inspect', machine });
    return () => { sequence.current++; };
  }, [machine]);

  const installLabel = needsPlugin && !state?.hasCli ? tr('安装 ov 和 {0} 插件', name)
    : needsPlugin ? tr('安装 {0} 插件', name) : tr('安装 OpenViking CLI');
  const refreshing = busy === 'inspect';
  const connecting = busy === 'cloud' || busy === 'connect';
  const machineLabel = machine === 'local' ? tr('Muho Server 所在机器') : machine;
  const example = tr('以后做调研时，聊天里只给我两条结论，详细内容放进报告。');

  return (
    <section className="rounded-xl border border-hairline bg-canvas/50 px-5 text-[13px] text-secondary" aria-busy={!!busy}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline py-3">
        <h2 className="flex items-center gap-2 font-semibold text-primary"><Server size={16} />{tr('执行机与记忆插件')}</h2>
        <div className="flex items-center gap-2">
          <select aria-label={tr('执行机')} value={machine} disabled={pending} onChange={e => onChange(e.target.value)}
            className="max-w-48 rounded-md border border-hairline bg-surface px-2 py-1 text-xs">
            {machines.map(item => <option key={item} value={item}>{item === 'local' ? tr('Muho Server 所在机器') : item}</option>)}
          </select>
          <button type="button" title={tr('重新检测')} disabled={!!busy} className="inline-flex items-center gap-1 p-1 text-xs hover:text-primary"
            onClick={() => void run({ action: 'inspect', machine })}>
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />{tr('重新检测')}
          </button>
        </div>
      </div>
      {!state && !error && <p className="py-4">{tr('正在检测执行机…')}</p>}
      {state && <div className="divide-y divide-hairline">
        <SetupStep done={!!state.hasCli && installed} index={1} title={tr('选择要记住你偏好的 Agent')}>
          <div className="flex flex-wrap gap-2">
            {clients.map(client => {
              const current = state.plugins[client] ?? 'unknown';
              return <button key={client} type="button" aria-pressed={client === host} disabled={!!busy}
                onClick={() => { setSelected(client); setError(''); }}
                className={`${button} ${client === host ? 'border-accent bg-accent-soft text-accent' : 'bg-surface'}`}>
                <NodeAppIcon node={{ agent: null, runningApp: client }} className="size-4" />
                {HARNESS_UI_META[client].shortLabel}
                <span className="text-[11px] text-muted">{states[current] ?? tr('未知')}</span>
              </button>;
            })}
          </div>
          {!host && <p>{tr('这台机器上没有检测到支持的 Agent。请选择其他执行机，或安装 Codex、Claude Code 后重新检测。')}</p>}
          {state.hasCli && <p className="text-xs text-muted">OpenViking CLI {state.version && 'v' + state.version} · {tr('已安装')}</p>}
          {plugin === 'disabled' && <p>{tr('请在 {0} 中启用 openviking-memory，然后重新检测。', name)}</p>}
          {plugin === 'unknown' && <p>{tr('无法确认插件状态。请在 {0} 中检查已安装的插件，然后重新检测。', name)}</p>}
          {needsInstall && <>
            <p className="text-xs leading-relaxed text-muted">
              {tr('在 {0} 上运行 OpenViking 官方安装器，按需补装 Node.js 和解压工具。系统可能要求管理员授权。', machineLabel)}
              {' '}<OfficialLink url={guide} label={tr('官方接入指南')} />
            </p>
            <button type="button" className={primary} disabled={!!busy}
              onClick={() => void run({
                action: 'install', machine, target: needsPlugin && host ? host : 'cli',
                includeCli: needsPlugin && !state.hasCli, withDependencies: true,
              })}>
              {busy === 'install' ? <LoaderCircle size={15} className="animate-spin" /> : <Download size={15} />}
              {busy === 'install' ? tr('安装中…') : installLabel}
            </button>
          </>}
        </SetupStep>

        <SetupStep done={!!state.online} index={2} title={state.online ? tr('服务在线') : tr('连接记忆服务')}>
          {!state.hasCli ? <p className="text-xs text-muted">{tr('安装后会自动检查已有连接。有云服务密钥就能直接接入，也可以在这台机器上部署。')}</p>
          : state.online && !editing ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-all text-xs text-muted">{state.endpoint ?? tr('执行机当前连接')}</span>
              <button type="button" className="text-xs text-accent hover:underline" disabled={!!busy}
                onClick={() => { setEditing(true); setKey(''); setError(''); }}>
                {tr('更换连接')}
              </button>
            </div>
          ) : (
            <form className="space-y-3" onSubmit={event => {
              event.preventDefault();
              if (busy) return;
              void run(provider === 'cloud' ? { action: 'cloud', machine, apiKey: key } : {
                action: 'connect', machine, endpoint: provider === 'local' ? 'http://127.0.0.1:1933' : endpoint, apiKey: key,
              });
            }}>
              {state.endpoint && !state.online && <p className="break-all text-xs text-amber-600">
                {tr('当前连接不可用，检查地址或启动服务后重新检测。')} {state.endpoint}
              </p>}
              <div className="flex flex-wrap gap-1 rounded-lg bg-elevated p-1">
                {(['cloud', 'custom', 'local'] as const).map(choice => (
                  <button type="button" key={choice} aria-pressed={choice === provider} disabled={!!busy}
                    onClick={() => { setProvider(choice); setKey(''); setError(''); }}
                    className={`flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-xs ${provider === choice ? 'bg-surface font-medium text-primary shadow-sm' : 'hover:text-primary'}`}>
                    {choice === 'cloud' ? tr('火山引擎云服务') : choice === 'custom' ? tr('已有服务地址') : tr('在本机部署')}
                  </button>
                ))}
              </div>
              {provider === 'custom' && <label className="block space-y-1">{tr('服务地址')}
                <input type="url" required className={field} placeholder="https://ov.example.com"
                  value={endpoint} disabled={!!busy} onChange={e => { setEndpoint(e.target.value); setKey(''); }} />
              </label>}
              {provider === 'local' && !state.hasServer ? (
                <>
                  <p>{tr('在 {0} 安装服务端及所需的 uv 和 Python。启动前需要配置向量模型和提取模型。', machineLabel)}</p>
                  <button type="button" className={primary} disabled={!!busy}
                    onClick={() => void run({ action: 'install', machine, target: 'server', withDependencies: true })}>
                    {busy === 'server' ? tr('安装中…') : tr('安装 OpenViking 服务端')}
                  </button>
                </>
              ) : <>
                {provider === 'local' && <>
                  <p>{tr('在 {0} 的终端依次执行以下命令，按向导配置向量模型与提取模型。', machineLabel)}</p>
                  <pre className="overflow-auto rounded-lg bg-surface p-3 font-mono-code text-xs">{'openviking-server init\nopenviking-server doctor\nopenviking-server'}</pre>
                  <p className="text-xs">{tr('保持终端运行，然后连接 http://127.0.0.1:1933。')}</p>
                </>}
                <label className="block space-y-1">
                  <span className="flex flex-wrap justify-between gap-2">
                    User API Key
                    {provider === 'cloud' && <OfficialLink label={tr('获取 API Key')} url={consoleUrl} />}
                  </span>
                  <input type="password" autoComplete="new-password" className={field} aria-label="User API Key"
                    required={provider === 'cloud'} value={key} disabled={!!busy}
                    placeholder={provider === 'cloud' ? tr('粘贴火山引擎 OpenViking 用户密钥') : tr('本机免密服务可留空')}
                    onChange={e => setKey(e.target.value)} />
                </label>
                <p className="text-xs text-muted">{tr('连接将保存到 {0} 的 ov 配置。启用的插件会向该服务发送对话。', machineLabel)}</p>
                <button type="submit" className={primary} disabled={!!busy}>{connecting ? tr('连接中…') : tr('连接并检查')}</button>
              </>}
              {editing && <button type="button" className="ml-3 text-xs" disabled={!!busy}
                onClick={() => { setEditing(false); setKey(''); setError(''); }}>{tr('取消')}</button>}
            </form>
          )}
        </SetupStep>

        <SetupStep done={false} index={3} title={tr('试试跨会话记忆')}>
          {!ready ? <p className="text-xs text-muted">{tr('插件启用并连接服务后，在同一 Mission 里开两次对话试试。')}</p>
          : paused ? <button type="button" className={button} onClick={onConfigure}>{tr('当前节点记忆已关闭，前往设置')}</button>
          : <>
            {onUseMission && <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="max-w-md text-xs leading-relaxed text-muted">{tr('当前沿用插件设置。按 Mission 记忆可让同一项目的节点共享偏好，并过滤 Muho 内部通信。')}</p>
              <button type="button" className={button} disabled={saving || !!busy} onClick={onUseMission}>
                {saving ? tr('保存中…') : tr('启用 Mission 记忆')}
              </button>
            </div>}
            <p>{tr('重启 {0}，按提示信任 OpenViking Hooks。在节点终端直接告诉它：', name)}</p>
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft px-3 py-2.5 text-primary">
              <blockquote className="flex-1">{example}</blockquote>
              <button type="button" className="text-xs text-accent" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(example);
                  setCopied(true);
                } catch { setError(tr('复制失败')); }
              }}>{copied ? tr('已复制') : tr('复制')}</button>
            </div>
            <p>{tr('正常退出并等待同步。在同一 Mission 新开会话，问“我希望怎么收到调研结果？”')}</p>
            <OfficialLink url={guide} label={tr('官方接入指南')} />
          </>}
        </SetupStep>
      </div>}
      {error && <div role="alert" className="space-y-2 py-3">
        <p className="text-red-500">{error}</p>
        <OfficialLink url={guide} label={tr('官方接入指南')} />
      </div>}
    </section>
  );
}
