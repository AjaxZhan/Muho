import { tr, getLocale } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { Brain, RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { Mission } from '../../types/muho';
import { ToggleSwitch } from '../ToggleSwitch';
import { MemoryMachinePanel } from './MemoryMachinePanel';
import { MemoryLocations } from './MemoryLocations';
import { daemonApi, type MemoryMachine, type OpenVikingSettings, type OpenVikingStatus } from '../../api/daemonClient';

const field = 'mt-1 w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-primary';
const button = 'rounded-lg border border-hairline px-3 py-1.5 hover:bg-subtle disabled:opacity-50';

export function OpenVikingPanel({ missions, initialMission, connected = true }: {
  missions: Pick<Mission, 'id' | 'name' | 'nodes'>[];
  initialMission?: string;
  connected?: boolean;
}) {
  const advanced = useRef<HTMLDetailsElement>(null);
  const [machine, setMachine] = useState('local');
  const [machines, setMachines] = useState(['local']);
  const [machineState, setMachineState] = useState<MemoryMachine>();
  const [chosen, setChosen] = useState(initialMission);
  useEffect(() => { setChosen(initialMission); }, [initialMission]);
  const current = missions.find(item => item.id === chosen) ?? missions[0];
  const mission = current?.id ?? '';
  const preferred = current?.nodes?.find(node => node.hc?.machine === machine && node.agent)?.agent?.client;
  function showSettings() {
    if (!advanced.current) return;
    advanced.current.open = true;
    advanced.current.scrollIntoView({ block: 'nearest' });
  }
  const [status, setStatus] = useState<OpenVikingStatus>();
  const [draft, setDraft] = useState<OpenVikingSettings>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [quickSetup, setQuickSetup] = useState(false);
  const [error, setError] = useState('');

  function load(value: OpenVikingStatus) {
    if (!value?.revision || !value.endpoint ||
        (value.missions !== null && !Array.isArray(value.missions))) {
      setError(tr('请更新 Muho Server 后再配置长期记忆'));
      return;
    }
    const { enabled, revision, endpoint, missions } = value;
    setStatus(value);
    setDraft({ enabled, revision, endpoint, missions, plugin: value.plugin });
  }

  useEffect(() => {
    if (!connected) return;
    let mounted = true;
    daemonApi.listMachines().then(result => {
      if (mounted && Array.isArray(result?.machines))
        setMachines([...new Set(['local', ...result.machines.map(item => item.name)])]);
    }).catch(() => { if (mounted) setError(tr('无法读取执行机列表')); });
    daemonApi.getOpenViking().then(value => {
      if (mounted) load(value);
    }).catch(() => {
      if (mounted) setError(tr('无法读取长期记忆配置'));
    });
    return () => { mounted = false; };
  }, [connected]);

  function edit(patch: Partial<OpenVikingSettings>) {
    if (draft) setDraft({ ...draft, ...patch });
    setFeedback('');
    setError('');
  }

  async function run(action: 'save' | 'test' | 'refresh' | 'enableMission') {
    setQuickSetup(action === 'enableMission');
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
          load(await daemonApi.saveOpenViking({
            ...draft,
            ...(action === 'enableMission' && {
              plugin: { scope: 'mission' as const, filter: true, userOnly: true },
            }),
            missions: draft.missions?.length === 0 ? status?.missions ?? null : draft.missions,
          }));
          setFeedback(action === 'enableMission' ? tr('已启用 Mission 记忆，重启 Agent 后生效。') : tr('配置已保存'));
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  const selected = draft?.missions;
  const policy = draft?.plugin;
  const dirty = !!draft && !!status && (
    draft.endpoint !== status.endpoint || draft.apiKey !== undefined ||
    draft.enabled !== status.enabled || JSON.stringify(draft.missions) !== JSON.stringify(status.missions) ||
    JSON.stringify(draft.plugin) !== JSON.stringify(status.plugin)
  );
  const managed = policy?.scope === 'mission' || policy?.scope === 'shared';
  const canReuse = status?.hasKey && status.endpoint === draft?.endpoint;
  const currentUrl = machineState?.machine === machine ? machineState.endpoint : undefined;
  return (
    <div className="space-y-5">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-primary">{tr('记忆')} <span className="font-normal text-muted">· OpenViking</span></h1>
        {connected && (!status || error) && <button type="button" className={button + ' flex items-center gap-2 text-xs text-secondary'}
          disabled={busy || dirty} onClick={() => void run('refresh')}>
          <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />{tr('刷新')}
        </button>}
      </header>
      {!connected && <p className="text-sm text-muted">{tr('连接 Muho Server 后可配置记忆。')}</p>}
      {connected && <>
        <MemoryMachinePanel key={machine} machine={machine} machines={machines} state={machineState}
          preferred={preferred === 'omp' ? undefined : preferred}
          paused={status?.plugin?.scope === 'off' || (!!status?.missions && !!mission &&
            status.plugin?.scope !== 'inherit' && !status.missions.includes(mission))}
          onConfigure={showSettings} saving={busy}
          onUseMission={!dirty && !status?.invalid && status?.plugin?.scope === 'inherit' && (!status.missions || status.missions.includes(mission))
            ? () => void run('enableMission') : undefined}
          onChange={name => { setMachine(name); setMachineState(undefined); }} onStatus={setMachineState} />
        {quickSetup && feedback && <p role="status" className="text-[13px] text-secondary">{feedback}</p>}
        {status && (machineState?.online || status.enabled || managed) &&
          <MemoryLocations key={mission} missions={missions} mission={mission} status={status} machine={machine}
            onChange={setChosen} pluginUrl={currentUrl} />}
        {status?.invalid && <p role="alert">{tr('请修复 Server 上的 openviking.json 并重启。')}</p>}
        {draft && status && !status.invalid && (
          <details ref={advanced}>
            <summary className="cursor-pointer py-2 text-[13px] font-medium text-secondary hover:text-primary">
              {tr('更多设置：记忆范围、消息过滤和 Muho Bot')}
            </summary>
          <fieldset className="mt-2 space-y-4 text-[13px] text-secondary" disabled={busy}>
            {policy && <section className="space-y-4 rounded-xl border border-hairline bg-canvas/50 p-5">
              <h2 className="flex items-center gap-2 font-semibold text-primary">
                <SlidersHorizontal size={16} />{tr('节点记忆')}
              </h2>
              <label className="flex flex-wrap items-center justify-between gap-2">{tr('插件作用域')}
                <select value={policy.scope} className={field + ' sm:w-auto'} onChange={event =>
                  edit({ plugin: { ...policy, scope: event.target.value as typeof policy.scope } })}>
                  <option value="inherit">{tr('沿用插件配置')}</option>
                  <option value="mission">{tr('个人偏好 + 当前 Mission')}</option>
                  <option value="shared">{tr('个人偏好 + 跨 Mission 共享')}</option>
                  <option value="off">{tr('关闭受管会话自动记忆')}</option>
                </select>
              </label>
              {policy.scope === 'inherit' && <p className="text-xs text-muted">
                {tr('选择 Mission 或共享模式，可过滤节点通信并定位记忆目录。')}
              </p>}
              {managed && <>
                <div className="flex items-center justify-between gap-4">
                  <div>{tr('过滤 Muho 内部通信')}
                    <p className="mt-1 text-xs text-muted">{tr('跳过节点信封和整批投递，保留直接在终端输入的消息。')}</p>
                  </div>
                  <ToggleSwitch label={tr('过滤 Muho 内部通信')} checked={policy.filter}
                    onChange={filter => edit({ plugin: { ...policy, filter } })} />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span>{tr('仅采集用户输入')}</span>
                  <ToggleSwitch label={tr('仅采集用户输入')} checked={policy.userOnly}
                    onChange={userOnly => edit({ plugin: { ...policy, userOnly } })} />
                </div>
              </>}
              <p className="text-xs leading-relaxed text-muted">{tr('适用于各执行机上新启动或重启的受管 Agent。插件使用该机的 ov 连接。')}</p>
            </section>}
            <section className="space-y-3 rounded-xl border border-hairline bg-canvas/50 p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 font-semibold text-primary"><Brain size={16} />{tr('Muho Bot 记忆')}
                  <button type="button" title={tr('重新读取配置和同步状态')} disabled={busy || dirty} onClick={() => void run('refresh')}>
                    <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />
                  </button>
                </h2>
                <ToggleSwitch label={tr('Muho Bot 记忆')} checked={draft.enabled}
                  onChange={enabled => edit({ enabled })} />
              </div>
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
              {draft.enabled && <button type="button" className={button}
                disabled={selected?.length === 0} onClick={() => void run('test')}>{tr('测试连接')}</button>}
            </section>
            {(managed || draft.enabled) && (
              <section className="space-y-3 rounded-xl border border-hairline bg-canvas/50 p-5">
                <label className="flex flex-wrap items-center justify-between gap-2 font-medium text-primary">{tr('记忆范围')}
                  <select className={field + ' sm:w-auto'} value={selected === null ? 'all' : 'selected'}
                    onChange={event => edit({ missions: event.target.value === 'all' ? null : [] })}>
                    <option value="all">{tr('全部 Mission 和未指定项目的对话')}</option>
                    <option value="selected">{tr('仅指定 Mission')}</option>
                  </select>
                </label>
                {selected && <div className="flex max-h-40 flex-wrap gap-3 overflow-auto">
                  {!missions.length && <span>{tr('暂无 Mission')}</span>}
                  {[...new Set([...missions.map(m => m.id), ...selected])].map(id =>
                    <label key={id} title={id} className="flex items-center gap-2">
                      <input type="checkbox" checked={selected.includes(id)} onChange={event =>
                        edit({ missions: event.target.checked ? [...selected, id] : selected.filter(value => value !== id) })} />
                      {missions.find(m => m.id === id)?.name || id}
                    </label>)}
                </div>}
              </section>
            )}
            <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 bg-surface py-3">
              {!quickSetup && feedback && <span role="status">{feedback}</span>}
              {dirty && <button type="button" className={button} onClick={() => {
                load(status); setError(''); setFeedback('');
              }}>{tr('取消')}</button>}
              <button type="button" className="rounded-lg bg-accent px-4 py-2 text-white disabled:opacity-50"
                disabled={!dirty || ((managed || draft.enabled) && selected?.length === 0)}
                onClick={() => void run('save')}>{busy ? tr('保存中…') : tr('保存')}</button>
            </div>
          </fieldset>
          </details>
        )}
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      </>}
    </div>
  );
}
