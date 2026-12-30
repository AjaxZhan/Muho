import { useEffect, useRef, useState } from 'react';
import { Check, Download, Plug, RefreshCw, Server } from 'lucide-react';
import { daemonApi, type MemoryHost, type MemoryMachine, type MemoryToolRequest } from '../../api/daemonClient';
import { HARNESS_UI_META } from '../../config/harnesses';
import { tr } from '../../i18n';

type InstallTarget = Extract<MemoryToolRequest, {action: 'install'}>['target'];

const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline px-3 py-1.5 text-xs hover:bg-elevated disabled:opacity-50';
const field = 'min-w-0 rounded-lg border border-hairline bg-surface px-3 py-2 text-primary';

interface Props {
  machine: string;
  machines: string[];
  state?: MemoryMachine;
  onChange: (machine: string) => void;
  onStatus: (value?: MemoryMachine) => void;
}

export function MemoryMachinePanel({ machine, machines, state, onChange, onStatus }: Props) {
  const [busy, setBusy] = useState<MemoryToolRequest['action'] | null>('inspect');
  const [target, setTarget] = useState<InstallTarget>();
  const [editing, setEditing] = useState(false);
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const sequence = useRef(0);

  async function run(request: MemoryToolRequest) {
    const id = ++sequence.current;
    setBusy(request.action);
    setError('');
    setMessage('');
    try {
      const next = await daemonApi.openVikingTools(request);
      if (id !== sequence.current) return;
      if (next?.machine !== machine || !next.plugins) throw new Error(tr('请更新 Muho Server 后再配置长期记忆'));
      onStatus(next);
      if (request.action === 'install') {
        const result = request.target === 'server' ? next.hasServer : request.target === 'cli' ? next.hasCli
          : ['installed', 'enabled', 'disabled'].includes(next.plugins[request.target] ?? '');
        if (result) setMessage(request.target === 'server'
          ? tr('已安装服务端，请在执行机上初始化模型并启动。') : tr('安装完成，请重启对应的 Agent。'));
        else setError(tr('安装器已退出，仍未检测到组件。请检查执行机环境。'));
        setTarget(undefined);
      }
      if (request.action === 'connect') {
        setKey('');
        setEditing(false);
        if (!next.online) setError(tr('已写入执行机配置，服务暂时不可达。'));
      }
    } catch (cause) {
      if (id !== sequence.current) return;
      if (request.action === 'inspect') onStatus(undefined);
      setTarget(undefined);
      setEditing(false);
      setKey('');
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      if (id === sequence.current) setBusy(null);
    }
  }

  useEffect(() => {
    void run({ action: 'inspect', machine });
    return () => { sequence.current++; };
  }, [machine]);

  const states = {
    installed: tr('已安装'), enabled: tr('已启用'), disabled: tr('已禁用'),
    unknown: tr('检测失败'), missing: tr('未安装'), unavailable: tr('未检测到'),
  };
  const clients = (Object.keys(state?.plugins ?? {}) as MemoryHost[]).filter(
    client => HARNESS_UI_META[client] && state?.plugins[client] !== 'unavailable',
  );
  const missingRuntime = target === 'server' ? !state?.hasUv : !state?.hasNode;
  const title = target === 'server' ? 'OpenViking Server'
    : target && target !== 'cli' ? HARNESS_UI_META[target].displayName : 'OpenViking CLI';
  const pending = busy === 'connect' || busy === 'install';
  const install = (client: InstallTarget) => (
    <button type="button" className={button} disabled={!!busy}
      onClick={() => { setTarget(client); setEditing(false); setKey(''); setError(''); setMessage(''); }}>
      <Download size={13} />{tr('安装')}
    </button>
  );

  return (
    <section className="overflow-hidden rounded-xl border border-hairline bg-canvas/50 text-[13px] text-secondary">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-3">
        <h2 className="flex items-center gap-2 font-semibold text-primary"><Server size={16} />{tr('执行机与记忆插件')}</h2>
        <div className="flex items-center gap-2">
          <select aria-label={tr('执行机')} value={machine} disabled={pending} onChange={e => onChange(e.target.value)}
            className="max-w-48 rounded-md border border-hairline bg-surface px-2 py-1 text-xs">
            {machines.map(name => <option key={name}>{name}</option>)}
          </select>
          <button type="button" title={tr('刷新')} disabled={!!busy} className="p-1 hover:text-primary"
            onClick={() => void run({ action: 'inspect', machine })}>
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>
      {busy === 'inspect' && !state && <p className="px-5 py-4">{tr('正在检测执行机…')}</p>}
      {state && (
        <div className="divide-y divide-hairline px-5">
          <div className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-primary">OpenViking CLI {state.version && <span className="font-mono-code text-xs text-muted">v{state.version}</span>}</p>
              <p className="mt-1 truncate text-xs text-muted" title={state.endpoint ?? ''}>
                {state.endpoint ?? (state.hasCli ? tr('执行机当前连接') : tr('未安装'))}
              </p>
            </div>
            {state.hasCli ? <>
              <span className={state.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                {state.online ? tr('服务在线') : tr('服务不可达')}
              </span>
              <button type="button" className={button} disabled={!!busy} onClick={() => {
                setEndpoint(state.endpoint ?? 'http://127.0.0.1:1933');
                setKey(''); setEditing(true); setTarget(undefined); setError(''); setMessage('');
              }}><Plug size={13} />{tr('配置连接')}</button>
            </> : install('cli')}
          </div>
          {editing && (
            <form className="space-y-3 py-4" onSubmit={event => {
              event.preventDefault();
              void run({ action: 'connect', machine, endpoint, apiKey: key });
            }}>
              <div className="grid gap-2 sm:grid-cols-2">
                <input type="url" required className={field} aria-label={tr('服务地址')} value={endpoint}
                  disabled={!!busy} onChange={event => { setEndpoint(event.target.value); setKey(''); }} />
                <input type="password" autoComplete="new-password" className={field}
                  placeholder="User API Key" aria-label="User API Key" value={key}
                  disabled={!!busy} onChange={event => setKey(event.target.value)} />
              </div>
              <p className="text-xs text-muted">{tr('在 {0} 上添加并激活 ov 连接，供该用户的 CLI 和插件使用。免密服务可留空。', machine)}</p>
              <div className="flex justify-end gap-2">
                <button type="button" className={button} disabled={!!busy} onClick={() => { setEditing(false); setKey(''); }}>{tr('取消')}</button>
                <button type="submit" className={button} disabled={!!busy}>{busy === 'connect' ? tr('连接中…') : tr('连接')}</button>
              </div>
            </form>
          )}
          <details className="py-2.5 text-xs">
            <summary className="cursor-pointer text-secondary">{tr('自建 OpenViking 服务')} · {state.hasServer ? tr('已安装') : tr('未检测到')}</summary>
            <div className="mt-2 flex items-center justify-between gap-2">
              <p>{tr('在 {0} 的终端依次执行以下命令，按向导配置向量模型与提取模型。', machine)}</p>
              {!state.hasServer && install('server')}
            </div>
            <pre className="mt-2 overflow-auto rounded-lg bg-surface px-3 py-2 font-mono-code">{'openviking-server init\nopenviking-server doctor\nopenviking-server'}</pre>
          </details>
          {clients.map(client => {
            const current = state.plugins[client] ?? 'unknown';
            return <div key={client} className="flex items-center gap-3 py-2.5">
              <span className="flex-1">{HARNESS_UI_META[client].displayName}</span>
              <span className="flex items-center gap-1 text-xs text-muted">
                {current === 'enabled' && <Check size={14} className="text-emerald-500" />}
                {states[current] ?? tr('未知')}
              </span>
              {current === 'missing' && install(client)}
              {current === 'disabled' && <span className="text-xs">{tr('在 Agent 中启用')}</span>}
            </div>;
          })}
          {!clients.length && <p className="py-3 text-xs text-muted">{tr('未检测到支持的 Agent')}</p>}
        </div>
      )}
      {target && (
        <div className="space-y-2 border-t border-hairline bg-surface px-5 py-4">
          <p className="font-medium text-primary">{tr('在 {0} 运行官方安装器，安装 {1}？', machine, title)}</p>
          <p className="text-xs">{tr('安装会修改该执行机的用户环境。启用插件后，对话将发送到该机配置的 OpenViking 服务。')}</p>
          {missingRuntime && <p className="text-xs text-amber-600">{target === 'server'
            ? tr('请先在执行机上安装 uv。') : tr('请先在执行机上安装 Node.js 18+ 和 npm。')}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={button} disabled={pending} onClick={() => setTarget(undefined)}>{tr('取消')}</button>
            <button type="button" className={button} disabled={!!busy || missingRuntime}
              onClick={() => void run({ action: 'install', machine, target })}>
              {busy === 'install' ? tr('安装中…') : tr('确认安装')}
            </button>
          </div>
        </div>
      )}
      {message && <p className="px-5 pb-3" role="status">{message}</p>}
      {error && <p role="alert" className="px-5 py-3 text-red-500">{error}</p>}
    </section>
  );
}
