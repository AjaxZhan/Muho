import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { tr } from '../../i18n';
import {
  buildLocalhostForwardUrl,
  getCachedDesktopBridge,
  invokeListPortForwards,
  invokeLocalOpenUrl,
  isRemoteServerContext,
  isTauriDesktop,
  parseLoopbackHttpUrl,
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

export function PersonalMemoryLink({ endpoint }: { endpoint: string }) {
  const [error, setError] = useState('');
  const link = studioLocation(endpoint, 'viking://~/memories/');
  async function openStudio(link: string) {
    setError('');
    try {
      const remote = isRemoteServerContext();
      const loopback = parseLoopbackHttpUrl(link);
      if (loopback && remote) {
        const serverId = getCachedDesktopBridge()?.activeServerId;
        const forwards = serverId ? await invokeListPortForwards() : [];
        const active = forwards.find(
          (item) =>
            item.serverId === serverId &&
            item.targetMachine === 'local' &&
            item.targetPort === loopback.port &&
            item.status === 'active',
        );
        if (!active) {
          setError(tr('请先转发 {0} 的端口 {1}，再打开 Studio。', 'local', loopback.port));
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

  return link ? (
    <div>
      <button type="button" onClick={() => void openStudio(link)} title={link}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline">
        {tr('管理我的记忆')}<ExternalLink size={13} />
      </button>
      {error && <p role="alert" className="mt-1 text-xs text-red-500">{error}</p>}
    </div>
  ) : null;
}
