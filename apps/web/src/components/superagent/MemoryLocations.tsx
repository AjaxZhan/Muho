import { useEffect, useState } from 'react';
import { Bot, Check, Copy, ExternalLink, FolderKanban, FolderOpen, Globe, User } from 'lucide-react';
import { daemonApi, type MemoryLocations as Locations, type OpenVikingStatus } from '../../api/daemonClient';
import { tr } from '../../i18n';
import type { Mission } from '../../types/muho';
import {
  buildLocalhostForwardUrl,
  getCachedDesktopBridge,
  invokeListPortForwards,
  invokeLocalOpenUrl,
  isRemoteServerContext,
  isTauriDesktop,
  parseLoopbackHttpUrl,
} from '../../utils/desktopBridge';
import { SelectableChipGroup, SettingsCard } from '../SettingsControls';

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

function kindIcon(kind: 'personal' | 'mission' | 'shared' | 'bot') {
  switch (kind) {
    case 'personal':
      return <User className="h-3.5 w-3.5" />;
    case 'mission':
      return <FolderKanban className="h-3.5 w-3.5" />;
    case 'shared':
      return <Globe className="h-3.5 w-3.5" />;
    case 'bot':
      return <Bot className="h-3.5 w-3.5" />;
  }
}

export function MemoryLocations({
  missions,
  mission,
  onChange,
  status,
  pluginUrl,
  machine,
}: {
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
        const active = forwards.find(
          (item) =>
            item.serverId === serverId &&
            item.targetMachine === target &&
            item.targetPort === loopback.port &&
            item.status === 'active',
        );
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
      daemonApi
        .openVikingLocations(mission)
        .then((result) => {
          if (!current) return;
          if (result?.revision !== status.revision || !Array.isArray(result.paths)) {
            setError(tr('配置已更新，请刷新。'));
            return;
          }
          setData(result);
        })
        .catch(() => {
          if (current) setError(tr('无法定位记忆目录'));
        });
    }
    return () => {
      current = false;
    };
  }, [mission, status.revision]);

  const names = {
    personal: tr('个人记忆'),
    mission: tr('Mission 记忆'),
    shared: tr('共享记忆'),
    bot: tr('Bot 记忆'),
  };

  const missionOptions = missions.map((item) => ({
    value: item.id,
    label: item.name && item.name !== item.id ? item.name : item.id,
    sublabel: item.name && item.name !== item.id ? item.id : undefined,
    title: item.name && item.name !== item.id ? `${item.name} · ${item.id}` : item.id,
  }));

  return (
    <SettingsCard
      icon={<FolderOpen className="h-4 w-4" />}
      title={tr('查看记忆')}
      subtitle={tr('若 Studio 与服务地址不同，请复制目录到 Studio 文件系统中打开。')}
      noPadding
    >
      {/* Direct Mission Selector (chips or searchable bounded list — no dropdown) */}
      {missions.length > 0 && (
        <div className="border-b border-hairline bg-canvas/45 px-4 py-3 sm:px-5 space-y-2">
          <div className="text-[11.5px] font-medium text-muted">{tr('当前 Mission')}</div>
          <SelectableChipGroup
            value={mission}
            options={missionOptions}
            onChange={onChange}
            ariaLabel={tr('当前 Mission')}
            size="sm"
            searchThreshold={6}
            searchPlaceholder={tr('搜索 Mission…')}
            maxScrollHeightClass="max-h-36"
          />
        </div>
      )}

      <div className="p-4 sm:p-5 text-[13px] text-secondary">
        {!mission && <p className="text-muted">{tr('暂无 Mission')}</p>}
        {mission && !data && !error && <p className="text-muted">{tr('加载中…')}</p>}

        {data && data.paths.length > 0 && (
          <div className="space-y-2">
            {data.paths.map(({ uri, kind }) => {
              const endpoint = kind === 'bot' ? status.endpoint : pluginUrl;
              const link = endpoint && studioLocation(endpoint, uri);
              const isCopied = copied === uri;
              return (
                <div
                  key={uri}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-canvas/55 px-3.5 py-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface text-secondary">
                      {kindIcon(kind)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-primary">{names[kind]}</p>
                      <code
                        title={uri}
                        className="mt-0.5 block break-all font-mono-code text-[11.5px] text-muted"
                      >
                        {uri}
                      </code>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(uri);
                          setCopied(uri);
                          window.setTimeout(() => {
                            setCopied((prev) => (prev === uri ? '' : prev));
                          }, 1800);
                        } catch {
                          setError(tr('复制地址失败，请手动复制'));
                        }
                      }}
                    >
                      {isCopied ? (
                        <Check size={13} className="text-emerald-500" />
                      ) : (
                        <Copy size={13} />
                      )}
                      <span>{isCopied ? tr('已复制') : tr('复制')}</span>
                    </button>
                    {link && (
                      <button
                        type="button"
                        onClick={() => void openStudio(link, kind === 'bot' ? 'local' : machine)}
                        title={link}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2.5 py-1.5 text-[12px] font-medium text-accent hover:brightness-95 transition-all cursor-pointer"
                      >
                        <span>{tr('打开 Studio')}</span>
                        <ExternalLink size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-400"
          >
            {error}
          </p>
        )}
      </div>
    </SettingsCard>
  );
}
