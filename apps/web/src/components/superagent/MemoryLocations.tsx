import { useEffect, useState } from 'react';
import { Copy, ExternalLink, FolderOpen } from 'lucide-react';
import { daemonApi, type MemoryLocations as Locations, type OpenVikingStatus } from '../../api/daemonClient';
import { tr } from '../../i18n';
import type { Mission } from '../../types/muho';
import {
  buildLocalhostForwardUrl, getCachedDesktopBridge, invokeListPortForwards,
  invokeLocalOpenUrl, isRemoteServerContext, isTauriDesktop, parseLoopbackHttpUrl,
} from '../../utils/desktopBridge';

export function studioLocation(endpoint: string, uri: string) {
  try {
    const url = new URL(endpoint);
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return;
    if (url.username || url.password || url.search || url.hash) return;
    url.pathname = url.pathname.replace(/\/$/, '') + '/studio/filesystem';
    url.searchParams.set('uri', uri);
    return url.href;
  } catch {
    return;
  }
}

export function MemoryLocations({ missions, mission, onChange, status, pluginUrl, machine }: {
  missions: Pick<Mission, 'id' | 'name'>[];
  mission: string;
  onChange: (id: string) => void;
  status: OpenVikingStatus;
  pluginUrl?: string | null;
  machine: string;
}) {
  const [data, setData] = useState<Locations>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  async function openStudio(link: string, target: string) {
    setError('');
    try {
      const remote = target !== 'local' || isRemoteServerContext();
      const loopback = parseLoopbackHttpUrl(link);
      if (loopback && remote) {
        const serverId = getCachedDesktopBridge()?.activeServerId;
        const forwards = serverId ? await invokeListPortForwards() : [];
        const active = forwards.find(item => item.serverId === serverId && item.targetMachine === target &&
          item.targetPort === loopback.port && item.status === 'active');
        if (!active) {
          setError(tr('请先转发 {0} 的端口 {1}，再打开 Studio。', target, loopback.port));
          return;
        }
        link = buildLocalhostForwardUrl(active.localPort, loopback.protocol, loopback.pathSuffix);
      }
      if (isTauriDesktop()) await invokeLocalOpenUrl(link);
      else window.open(link, '_blank', 'noopener,noreferrer');
    } catch {
      setError(tr('无法打开 Studio，请复制目录。'));
    }
  }
  useEffect(() => {
    let current = true;
    setData(undefined);
    setCopied('');
    setError('');
    if (mission) {
      daemonApi.openVikingLocations(mission).then(result => {
        if (!current) return;
        if (result?.revision !== status.revision || !Array.isArray(result.paths)) {
          setError(tr('配置已更新，请刷新。'));
          return;
        }
        setData(result);
      }).catch(() => { if (current) setError(tr('无法定位记忆目录')); });
    }
    return () => { current = false; };
  }, [mission, status.revision]);

  const names = {
    personal: tr('个人记忆'), mission: tr('Mission 记忆'), shared: tr('共享记忆'), bot: tr('Bot 记忆'),
  };
  return (
    <section className="rounded-xl border border-hairline bg-canvas/50 px-5 py-4 text-[13px] text-secondary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold text-primary"><FolderOpen size={16} />{tr('查看记忆')}</h2>
        {missions.length > 0 && (
          <select className="max-w-full rounded-md border border-hairline bg-surface px-2 py-1 text-xs sm:max-w-64"
            value={mission} aria-label={tr('当前 Mission')} onChange={event => onChange(event.target.value)}>
            {missions.map(item => <option key={item.id} value={item.id}>
              {item.name && item.name !== item.id ? item.name + ' · ' : ''}{item.id}
            </option>)}
          </select>
        )}
      </div>
      {!mission && <p className="mt-3 text-muted">{tr('暂无 Mission')}</p>}
      {mission && !data && !error && <p className="mt-3 text-muted">{tr('加载中…')}</p>}
      {data?.paths.map(({ uri, kind }) => {
        const endpoint = kind === 'bot' ? status.endpoint : pluginUrl;
        const link = endpoint && studioLocation(endpoint, uri);
        return <div key={uri} className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
          <div className="min-w-0 flex-1">
            <p>{names[kind]}</p>
            <code title={uri} className="mt-1 block break-all font-mono-code text-[11px] text-muted">{uri}</code>
          </div>
          <button type="button" className="flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-elevated"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(uri);
                setCopied(uri);
              } catch { setError(tr('复制地址失败，请手动复制')); }
            }}><Copy size={13} />{copied === uri ? tr('已复制') : tr('复制')}</button>
          {link && <button type="button" onClick={() => void openStudio(link, kind === 'bot' ? 'local' : machine)} title={link}
            className="flex items-center gap-1 text-xs font-medium text-accent hover:underline">
            {tr('打开 Studio')}<ExternalLink size={13} />
          </button>}
        </div>;
      })}
      {data && <p className="mt-3 text-xs text-muted">{tr('若 Studio 与服务地址不同，请复制目录到 Studio 文件系统中打开。')}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-500">{error}</p>}
    </section>
  );
}
