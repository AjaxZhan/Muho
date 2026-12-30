import { Archive, ArchiveRestore, RefreshCw, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { daemonApi, type ArchivedMission } from '../api/daemonClient';
import { getLocale, tr } from '../i18n';
import type { Mission } from '../types/muho';
import { MissionMonogram } from './MissionMonogram';

export type MissionArchiveTarget = Pick<Mission, 'id' | 'name'> | 'list';

interface Props {
  target: MissionArchiveTarget;
  onChange: (id: string, archived: boolean) => Promise<void>;
  onClose: () => void;
}

export function MissionArchiveDialog({ target, onChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [missions, setMissions] = useState<ArchivedMission[] | null>(null);
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    if (target !== 'list') return;
    let cancelled = false;
    setError('');
    setMissions(null);
    daemonApi.listArchivedMissions().then(
      (items) => { if (!cancelled) setMissions(items); },
      (err) => { if (!cancelled) setError(String(err)); },
    );
    return () => { cancelled = true; };
  }, [target, reload]);

  const submit = async (id: string) => {
    setPending(id);
    setError('');
    try {
      await onChange(id, target !== 'list');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPending(null);
    }
  };

  const term = query.trim().toLowerCase();
  const results = missions?.filter((m) => [m.id, m.name].some((s) => s.toLowerCase().includes(term)));
  return (
    <dialog
      ref={dialog}
      aria-labelledby="mission-archive-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
      className="m-auto w-[min(480px,92vw)] overflow-hidden rounded-2xl border border-hairline bg-surface text-primary shadow-2xl backdrop:bg-black/40"
    >
      <header className="flex items-center gap-2 border-b border-hairline px-5 py-4">
        <Archive className="h-4 w-4 text-accent" />
        <h2 id="mission-archive-title" className="flex-1 text-[15px] font-semibold">
          {target === 'list' ? tr('已归档的 Mission') : tr('归档 Mission')}
        </h2>
        {target === 'list' && (
          <button type="button" title={tr('刷新')} disabled={!!pending}
            className="rounded-md p-1.5 text-muted hover:bg-elevated" onClick={() => setReload(n => n + 1)}>
            <RefreshCw className="h-4 w-4" />
          </button>
        )}
        <button type="button" aria-label={tr('关闭')} disabled={!!pending}
          className="rounded-md p-1.5 text-muted hover:bg-elevated" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </header>
      {error && <p role="alert" className="mx-5 mt-4 break-words text-[13px] text-rose-500">{error}</p>}
      {target === 'list' ? (
        <div className="p-4">
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-hairline bg-canvas px-3 focus-within:border-accent">
            <Search className="h-3.5 w-3.5 text-muted" />
            <input value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder={tr('搜索 Mission 名称或 ID')} aria-label={tr('搜索 Mission 名称或 ID')}
              className="h-9 min-w-0 flex-1 bg-transparent text-[13px] outline-none" />
          </div>
          <div className="max-h-[52vh] divide-y divide-hairline overflow-y-auto">
            {results?.map(m => (
              <div key={m.id} className="flex items-center gap-3 px-1 py-3">
                <MissionMonogram id={m.id} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium" title={m.name}>{m.name}</div>
                  <div className="truncate text-xs text-muted" title={m.id}>
                    {m.id} · {tr('共 {0} 个节点', m.nodeCount)} · {new Date(m.archivedAt).toLocaleDateString(getLocale())}
                  </div>
                </div>
                <button type="button" disabled={!!pending} onClick={() => void submit(m.id)}
                  aria-label={tr('恢复 Mission {0}', m.name)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-hairline px-3 py-1.5 text-[13px] hover:bg-elevated disabled:opacity-50">
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  {pending === m.id ? tr('恢复中…') : tr('恢复')}
                </button>
              </div>
            ))}
            {!error && !results?.length && (
              <p className="py-8 text-center text-[13px] text-muted">
                {!missions ? tr('加载中…') : term ? tr('没有匹配的 Mission') : tr('暂无已归档的 Mission')}
              </p>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-3 px-5 py-5 text-[13px] leading-relaxed text-secondary">
            <p className="break-words text-[15px] font-medium text-primary">{target.name} · {target.id}</p>
            <p>{tr('归档后，Mission 将移出日常列表，暂停自动调度和自动续跑。已启动的终端会继续运行。')}</p>
            <p>{tr('节点、会话、看板和文件都会保留。可从侧边栏的「已归档的 Mission」恢复。')}</p>
          </div>
          <footer className="flex justify-end gap-2 border-t border-hairline bg-rail px-5 py-3 text-[13px]">
            <button type="button" disabled={!!pending} onClick={onClose}
              className="rounded-lg border border-hairline bg-surface px-4 py-2 hover:bg-elevated">{tr('取消')}</button>
            <button type="button" disabled={!!pending} onClick={() => void submit(target.id)}
              className="rounded-lg bg-accent px-4 py-2 font-medium hover:opacity-90 disabled:opacity-50">
              {pending ? tr('归档中…') : tr('归档 Mission')}
            </button>
          </footer>
        </>
      )}
    </dialog>
  );
}
