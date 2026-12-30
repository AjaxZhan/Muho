import { useEffect, useState } from 'react';
import { ExternalLink, NotebookPen, RefreshCw } from 'lucide-react';
import { daemonApi } from '../../api/daemonClient';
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

interface Note {
  mission: string;
  text: string;
  sha256: string | null;
}

export function MissionNotes({ missions, initialMission }: {
  missions: Pick<Mission, 'id' | 'name'>[];
  initialMission?: string;
}) {
  const [chosen, setChosen] = useState(initialMission);
  const [saved, setSaved] = useState<Note>();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [conflict, setConflict] = useState(false);
  const mission = chosen || missions[0]?.id || '';
  const dirty = saved?.mission === mission && saved.text !== draft;
  const available = !!mission && missions.some(m => m.id === mission);

  useEffect(() => {
    if (!dirty && !saving) setChosen(initialMission);
  }, [initialMission]);

  useEffect(() => {
    if (!available) return;
    let active = true;
    setSaved(undefined);
    setDraft('');
    setError('');
    setConflict(false);
    daemonApi.readMissionNotes(mission).then(note => {
      if (!active) return;
      if (typeof note?.text !== 'string' || !note.sha256) throw new Error();
      setSaved({ ...note, mission });
      setDraft(note.text);
    }).catch(cause => {
      if (!active) return;
      if (cause?.status === 404 && cause.kind === 'not_found') setSaved({ mission, text: '', sha256: null });
      else setError(tr('无法读取 Mission 笔记'));
    });
    return () => { active = false; };
  }, [mission, available, refresh]);

  async function save() {
    if (!available || !saved || saving || !dirty) return;
    setSaving(true);
    setError('');
    try {
      const result = await daemonApi.saveMissionNotes(mission, draft, saved.sha256);
      if (!result?.sha256) throw new Error();
      setSaved({ mission, text: draft, sha256: result.sha256 });
      setConflict(false);
    } catch (cause) {
      const changed = (cause as {status?: number})?.status === 409;
      setConflict(changed);
      setError(changed ? tr('笔记已被修改。请先复制草稿，再重新加载。') : tr('保存失败'));
    } finally {
      setSaving(false);
    }
  }

  const options = missions.map(item => ({
    value: item.id, label: item.name || item.id,
    sublabel: item.name && item.name !== item.id ? item.id : undefined,
  }));

  return (
    <SettingsCard title={tr('Mission 笔记')} icon={<NotebookPen size={16} />}
      subtitle={tr('项目经验保存在当前 Mission 的 shared/MEMORY.md，同一 Mission 的节点可读取。')}>
      <div className="space-y-3 text-[13px] text-secondary">
        {missions.length > 0 && <SelectableChipGroup value={mission} options={options}
          disabled={saving || (available && dirty)} onChange={setChosen} ariaLabel={tr('当前 Mission')}
          searchThreshold={6} searchPlaceholder={tr('搜索 Mission…')} maxScrollHeightClass="max-h-36" />}
        {!available ? <p>{tr('请选择一个可用的 Mission')}</p> : saved?.mission === mission ? (
          <>
            <textarea aria-label={tr('Mission 笔记')} value={draft} disabled={saving} rows={5}
              onChange={event => setDraft(event.target.value)}
              placeholder={tr('例如：本项目的调研报告要附实验数据和原始链接。')}
              className="w-full resize-y rounded-lg border border-hairline bg-canvas p-3 text-primary focus:border-accent focus:outline-none" />
            <div className="flex flex-wrap items-center justify-end gap-3">
              {dirty && <button type="button" disabled={saving} onClick={() => {
                setDraft(saved.text); setError(''); setConflict(false);
              }}>{tr('取消')}</button>}
              <button type="button" disabled={!dirty || saving || conflict} onClick={() => void save()}
                className="rounded-lg bg-accent px-4 py-2 font-medium disabled:opacity-50">
                {saving ? tr('保存中…') : tr('保存笔记')}
              </button>
            </div>
          </>
        ) : !error && <p>{tr('加载中…')}</p>}
        {error && <p role="alert" className="text-red-500">{error}</p>}
        {available && (!dirty || conflict) && <button type="button" disabled={saving}
          className="flex items-center gap-1 text-xs hover:text-primary" onClick={() => setRefresh(n => n + 1)}>
          <RefreshCw size={13}/>{tr('重新加载笔记')}
        </button>}
      </div>
    </SettingsCard>
  );
}
