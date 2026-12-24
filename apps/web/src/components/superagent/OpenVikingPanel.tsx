import { tr, getLocale } from '../../i18n';
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { daemonApi, type OpenVikingSettings, type OpenVikingStatus } from '../../api/daemonClient';

const field = 'mt-1 w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-primary';
const button = 'rounded-lg border border-hairline px-3 py-1.5 hover:bg-subtle disabled:opacity-50';

export function OpenVikingPanel({ missions }: { missions: string[] }) {
  const [status, setStatus] = useState<OpenVikingStatus>();
  const [draft, setDraft] = useState<OpenVikingSettings>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  function load(value: OpenVikingStatus) {
    if (!value?.revision || !value.endpoint ||
        (value.missions !== null && !Array.isArray(value.missions))) {
      setError(tr('请更新 Muho Server 后再配置长期记忆'));
      return;
    }
    const { enabled, revision, endpoint, missions } = value;
    setStatus(value);
    setDraft({ enabled, revision, endpoint, missions });
  }

  useEffect(() => {
    let mounted = true;
    daemonApi.getOpenViking().then(value => {
      if (mounted) load(value);
    }).catch(() => {
      if (mounted) setError(tr('无法读取长期记忆配置'));
    });
    return () => { mounted = false; };
  }, []);

  function edit(patch: Partial<OpenVikingSettings>) {
    if (draft) setDraft({ ...draft, ...patch });
    setFeedback('');
    setError('');
  }

  function toggle(enabled: boolean) {
    if (!enabled && status) {
      setDraft({ enabled, endpoint: status.endpoint, missions: status.missions, revision: status.revision });
      setError('');
      setFeedback('');
      return;
    }
    edit({ enabled });
  }

  async function run(action: 'save' | 'test' | 'refresh') {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      if (action === 'refresh') {
        load(await daemonApi.getOpenViking());
      } else if (draft) {
        if (action === 'test') {
          const { version } = await daemonApi.testOpenViking(draft);
          setFeedback(tr('OpenViking {0} 已连接，检索正常', version));
        } else {
          load(await daemonApi.saveOpenViking(draft));
          setFeedback(tr('配置已保存'));
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  const selected = draft?.missions;
  const canReuse = status?.hasKey && status.endpoint === draft?.endpoint;
  return (
    <section className="max-w-xl space-y-3 rounded-xl border border-hairline bg-canvas/50 p-5 text-[12px] text-secondary">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium text-primary">{tr('长期记忆 · OpenViking')}</h2>
        <button type="button" className="flex items-center gap-1.5 hover:text-primary" disabled={busy}
          title={tr('重新读取配置和同步状态')} onClick={() => void run('refresh')}>
          {status && (status.enabled ? tr('已启用') : tr('已关闭'))}
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {status?.invalid && <p role="alert">{tr('请修复 Server 上的 openviking.json 并重启。')}</p>}
      {draft && status && !status.invalid && (
        <fieldset className="space-y-3" disabled={busy}>
          <label className="flex items-center gap-2 text-primary">
            <input type="checkbox" checked={draft.enabled}
              onChange={event => toggle(event.target.checked)} />
            {tr('自动记忆和召回')}
          </label>
          {draft.enabled && (
            <>
              <p className="text-muted">{tr('从启用起，Muho Server 会将所选范围内的查询、已处理的用户消息和验收结论脱敏后发送给 OpenViking 及其配置的模型。')}</p>
              <p className="text-muted">{tr('更换地址或密钥将使用独立的记忆空间。关闭后保留已有记忆并暂停同步。')}</p>
              <label className="block">{tr('服务地址（从 Muho Server 访问）')}
                <input className={field} type="url" value={draft.endpoint}
                  onChange={event => edit({ endpoint: event.target.value, apiKey: undefined })} />
              </label>
              <label className="block">API Key
                <input type="password" autoComplete="new-password" className={field}
                  value={draft.apiKey ?? ''}
                  placeholder={canReuse && draft.apiKey === undefined ? tr('已保存，留空沿用') : tr('本机免密服务可留空')}
                  onChange={event => edit({ apiKey: event.target.value || undefined })} />
              </label>
              {canReuse && <button className="text-muted hover:text-primary" type="button"
                onClick={() => edit({ apiKey: draft.apiKey === '' ? undefined : '' })}>
                {draft.apiKey === '' ? tr('保存时清除密钥 · 撤销') : tr('清除已保存的密钥')}
              </button>}
              <label className="block">{tr('记忆范围')}
                <select className={field} value={selected === null ? 'all' : 'selected'}
                  onChange={event => edit({ missions: event.target.value === 'all' ? null : [] })}>
                  <option value="all">{tr('全部 Mission 和未指定项目的对话')}</option>
                  <option value="selected">{tr('仅指定 Mission')}</option>
                </select>
              </label>
              {selected && <div className="flex max-h-36 flex-wrap gap-3 overflow-auto">
                {missions.length === 0 && <span>{tr('暂无 Mission')}</span>}
                {[...new Set([...missions, ...selected])].map(id => <label className="flex items-center gap-2" key={id}>
                  <input type="checkbox" checked={selected.includes(id)}
                    onChange={event => edit({ missions: event.target.checked
                      ? [...selected, id] : selected.filter(value => value !== id) })} />
                  {id}
                </label>)}
              </div>}
            </>
          )}
          {status.enabled && (
            <div className="space-y-1 text-muted">
              <p>{tr('待同步')} {status.pending} {tr('条 ·')} {status.lastSync
                ? tr('最近同步 ') + new Date(status.lastSync).toLocaleString(getLocale()) : tr('等待首次同步')}</p>
              {status.recallError && <p>{tr('检索暂不可用，当前使用本地历史')}</p>}
              {status.syncError && <p>{status.syncError}</p>}
            </div>
          )}
          {(draft.enabled || status.enabled) && <div className="flex justify-end gap-2">
            {draft.enabled && <button type="button" className={button}
              disabled={selected?.length === 0} onClick={() => void run('test')}>{tr('测试连接')}</button>}
            <button type="button" className="rounded-lg bg-accent px-3 py-1.5 text-primary disabled:opacity-50"
              disabled={draft.enabled && selected?.length === 0} onClick={() => void run('save')}>
              {draft.enabled ? tr('保存并启用') : tr('关闭记忆')}
            </button>
          </div>}
        </fieldset>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert" className="text-red-500">{error}</p>}
    </section>
  );
}
