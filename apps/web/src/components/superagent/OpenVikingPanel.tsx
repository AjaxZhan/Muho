import { useEffect, useState } from 'react';
import { Brain, RefreshCw, Wrench } from 'lucide-react';
import { daemonApi, type MemoryMachine, type OpenVikingSettings, type OpenVikingStatus } from '../../api/daemonClient';
import { getLocale, tr } from '../../i18n';
import { SegmentedControl, SettingsCard, SettingsPageHeader, SettingsRow } from '../SettingsControls';
import { ToggleSwitch } from '../ToggleSwitch';
import { MemoryMachinePanel, OfficialLink, consoleUrl } from './MemoryMachinePanel';
import { PersonalMemoryLink } from './MemoryLocations';

const field = 'w-full min-w-0 rounded-lg border border-hairline bg-canvas px-3 py-2 text-primary focus:border-accent focus:outline-none';
const button = 'inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-2 text-xs font-medium hover:bg-elevated disabled:opacity-50';
const cloud = 'https://api.vikingdb.cn-beijing.volces.com/openviking';
const local = 'http://127.0.0.1:1933';

function OptionalTools() {
  const [machine, setMachine] = useState('local');
  const [machines, setMachines] = useState(['local']);
  const [state, setState] = useState<MemoryMachine>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    daemonApi.listMachines().then(result => {
      if (current && Array.isArray(result?.machines))
        setMachines([...new Set(['local', ...result.machines.map(item => item.name)])]);
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, []);
  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-muted">
        {tr('Muho 受管会话由 Server 统一处理记忆。独立运行的 CLI 和插件使用各执行机的 ov 配置。')}
      </p>
      {error && <p role="alert">{tr('无法读取执行机列表')}</p>}
      <MemoryMachinePanel machine={machine} machines={machines} state={state}
        onChange={name => { if (name !== machine) { setMachine(name); setState(undefined); } }}
        onStatus={setState} />
    </div>
  );
}

export function OpenVikingPanel({ connected = true }: { connected?: boolean }) {
  const [status, setStatus] = useState<OpenVikingStatus>();
  const [draft, setDraft] = useState<OpenVikingSettings>();
  const [action, setAction] = useState<'save' | 'test' | 'refresh'>();
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [tools, setTools] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [provider, setProvider] = useState<'cloud' | 'existing' | 'local'>('cloud');

  function load(value: OpenVikingStatus) {
    if (value?.mode !== 'personal' || !value.revision || !value.endpoint ||
        [value.enabled, value.capture, value.recall, value.filter].some(flag => typeof flag !== 'boolean')) {
      throw new Error(tr('请更新 Muho Server 后再配置长期记忆'));
    }
    const { mode, enabled, endpoint, revision, capture, recall, filter } = value;
    setError('');
    setFeedback('');
    setStatus(value);
    setDraft({ mode, enabled, endpoint, revision, capture, recall, filter });
    setProvider(endpoint === cloud ? 'cloud' : endpoint === local ? 'local' : 'existing');
    setEditing(false);
  }

  useEffect(() => {
    if (!connected) {
      setStatus(undefined);
      setDraft(undefined);
      return;
    }
    let current = true;
    daemonApi.getOpenViking().then(value => { if (current) load(value); })
      .catch(cause => { if (current) setError(cause instanceof Error ? cause.message : tr('无法读取长期记忆配置')); });
    return () => { current = false; };
  }, [connected]);

  function change(patch: Partial<OpenVikingSettings>) {
    if (draft) setDraft({ ...draft, ...patch });
    setError('');
    setFeedback('');
  }

  async function installLocal() {
    setInstalling(true);
    setError('');
    setFeedback('');
    try {
      const result = await daemonApi.openVikingTools({
        action: 'install', target: 'server', machine: 'local', withDependencies: true,
      });
      if (!result?.hasServer) throw new Error(tr('安装器已退出，仍未检测到组件。请检查执行机环境。'));
      setFeedback(tr('服务端已安装，请在 Muho Server 所在机器上初始化并启动。'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      setInstalling(false);
    }
  }

  async function run(next: 'save' | 'test' | 'refresh', settings = draft) {
    setAction(next);
    setError('');
    setFeedback('');
    try {
      if (next === 'refresh') load(await daemonApi.getOpenViking());
      else if (settings && next === 'test') {
        const { version } = await daemonApi.testOpenViking(settings);
        setFeedback(setup
          ? tr('连接成功。点击「保存并启用」开始使用个人记忆。')
          : tr('OpenViking {0} 已连接，检索正常', version));
      } else if (settings) {
        load(await daemonApi.saveOpenViking(settings));
        setFeedback(setup ? tr('个人记忆已启用。请重启已有的受管节点。') : tr('配置已保存'));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      setAction(undefined);
    }
  }

  const busy = !!action || installing;
  const setup = !!status && (status.needsReview || !(status.configured ?? status.enabled));
  const showConnection = setup || editing;
  const dirty = draft && status && (draft.endpoint !== status.endpoint || draft.apiKey !== undefined ||
    draft.capture !== status.capture || draft.recall !== status.recall || draft.filter !== status.filter);
  const reuse = status?.hasKey && draft?.endpoint === status?.endpoint;
  const missingKey = provider === 'cloud' && !draft?.apiKey?.trim() && !(reuse && draft?.apiKey === undefined);
  const controls = [
    ['capture', tr('自动记忆用户偏好'), tr('只提交从新用户输入中筛出的个人习惯和背景候选。')],
    ['recall', tr('自动召回个人记忆'), tr('受管节点获取上下文、Bot 回答和委派时参考你的偏好。')],
    ['filter', tr('过滤 Muho 内部通信'), tr('跳过节点消息、系统通知和批量投递。')],
  ] as const;
  return (
    <div className="space-y-5">
      <SettingsPageHeader title={tr('记忆')} description={tr('Muho Bot 和受管节点在所有 Mission 中共用你的个人偏好。')}
        actions={connected && <button type="button" className={button} disabled={busy || (!error && (!status || !!dirty))}
          onClick={() => void run('refresh')}><RefreshCw size={14} />{tr('刷新')}</button>} />
      {!connected ? <p className="text-sm text-muted">{tr('连接 Muho Server 后可配置记忆。')}</p> : <>
        <SettingsCard title={tr('个人记忆')} icon={<Brain size={16} />} subtitle="OpenViking"
          headerAction={status && draft && !status.invalid && !setup && <>
            <span className="text-xs text-secondary">{status.enabled ? tr('已启用') : tr('未启用')}</span>
            <ToggleSwitch checked={status.enabled} disabled={busy || editing}
              label={tr('启用个人记忆')} onChange={enabled => void run('save', { ...draft, enabled })} />
          </>}>
          {status?.invalid && <p role="alert">{tr('请修复 Server 上的 openviking.json 并重启。')}</p>}
          {status?.needsReview && <p className="mb-3 text-xs leading-relaxed text-amber-600">
            {tr('旧项目记忆和待同步内容已保留。启用后只处理新输入，所有 Mission 使用同一个 OpenViking 用户。')}
          </p>}
          {status && !status.invalid && draft && <fieldset disabled={busy} className="space-y-4 text-[13px] text-secondary">
            {showConnection ? (
              <div className="space-y-3">
                <SegmentedControl value={provider} ariaLabel={tr('连接记忆服务')} wrap
                  options={[
                    {value: 'cloud', label: tr('火山引擎云服务')},
                    {value: 'existing', label: tr('已有服务地址')},
                    {value: 'local', label: tr('在本机部署')},
                  ]}
                  onChange={next => {
                    setProvider(next);
                    change({endpoint: next === 'cloud' ? cloud : next === 'local' ? local :
                      status.endpoint !== cloud && status.endpoint !== local ? status.endpoint : '', apiKey: undefined});
                  }} />
                {provider === 'existing' && <label className="block space-y-1">
                  {tr('服务地址（从 Muho Server 访问）')}
                  <input type="url" className={field} value={draft.endpoint} placeholder="https://ov.example.com"
                    onChange={e => change({endpoint: e.target.value, apiKey: undefined})} />
                </label>}
                {provider === 'local' && <details className="space-y-2 text-xs leading-relaxed">
                  <summary className="cursor-pointer text-secondary">
                    {local} · {tr('安装与启动说明')}
                  </summary>
                  <p>{tr('在 Muho Server 所在机器安装服务端、uv 和 Python，默认端口为 1933。')}</p>
                  <button type="button" className={button} onClick={() => void installLocal()}>
                    {installing ? tr('安装中…') : tr('安装 OpenViking 服务端')}
                  </button>
                  <p>{tr('首次使用请在该机终端配置模型并启动服务，然后测试连接。')}</p>
                  <pre className="overflow-auto rounded-lg bg-canvas p-3 font-mono-code">{'openviking-server init\nopenviking-server doctor\nopenviking-server'}</pre>
                </details>}
                <label className="block space-y-1">
                  <span className="flex items-center justify-between gap-2">User API Key
                    {provider === 'cloud' && <OfficialLink label={tr('获取 API Key')} url={consoleUrl} />}
                  </span>
                  <input className={field} type="password" autoComplete="new-password" value={draft.apiKey ?? ''}
                    placeholder={reuse && draft.apiKey === undefined ? tr('已保存，留空沿用') :
                      provider === 'cloud' ? tr('粘贴火山引擎 OpenViking 用户密钥') : tr('本机免密服务可留空')}
                    onChange={e => change({apiKey: e.target.value || undefined})} />
                </label>
                {reuse && provider !== 'cloud' && <button type="button" className="text-xs text-muted"
                  onClick={() => change({apiKey: draft.apiKey === '' ? undefined : ''})}>
                  {draft.apiKey === '' ? tr('保存时清除密钥 · 撤销') : tr('清除已保存的密钥')}
                </button>}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="mr-auto min-w-0 break-all font-mono-code text-xs">{status.endpoint}</span>
                <button className={button} type="button" onClick={() => void run('test')}>{tr('测试连接')}</button>
                <button className={button} type="button" onClick={() => {
                  setEditing(true);
                  setFeedback('');
                  setError('');
                }}>{tr('更换连接')}</button>
              </div>
            )}
            {!editing && (setup || status.enabled) && (
              <div className="space-y-4 border-t border-hairline pt-4">
                {setup && <p className="text-xs font-medium">{tr('启用时的选项')}</p>}
                {controls.map(([id, title, description]) => (
                  <SettingsRow key={id} title={title} description={description}
                    control={<ToggleSwitch label={title} checked={draft[id]} onChange={value => {
                      if (setup) change({ [id]: value });
                      else void run('save', { ...draft, [id]: value });
                    }} />} />
                ))}
              </div>
            )}
            {showConnection && <div className="flex flex-wrap items-center justify-end gap-2">
              {editing && <button type="button" className={button} onClick={() => load(status)}>{tr('取消')}</button>}
              <button className={button} type="button" disabled={missingKey || !draft.endpoint.trim()}
                onClick={() => void run('test')}>{tr('测试连接')}</button>
              <button type="button" className="rounded-lg bg-accent px-4 py-2 text-xs font-medium disabled:opacity-50"
                disabled={missingKey || !draft.endpoint.trim() || (!setup && !dirty)}
                onClick={() => void run('save', { ...draft, enabled: setup || status.enabled })}>
                {setup ? tr('保存并启用') : tr('保存修改')}
              </button>
            </div>}
            {action === 'save' && <p role="status" className="text-xs">{tr('保存中…')}</p>}
            {feedback && <p role="status" className="text-xs">{feedback}</p>}
            {status.enabled && !editing && <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{tr('待同步')} {status.pending} {tr('条 ·')}{status.lastSync
                  ? tr('最近同步 ') + new Date(status.lastSync).toLocaleString(getLocale()) : tr('等待首次同步')}</span>
                <PersonalMemoryLink endpoint={status.endpoint} />
              </div>
              {status.capture && status.recall && !status.lastSync && <p className="rounded-lg bg-accent-soft p-3 text-xs leading-relaxed">
                {tr('试一试：告诉 Agent「以后调研先给结论」。同步后在另一个 Mission 的新会话里问「我喜欢怎样的调研报告？」')}
              </p>}
              {status.recallError && <p>{tr('检索暂不可用，当前使用本地历史')}</p>}
              {status.syncError && <p role="alert">{status.syncError}</p>}
            </>}
          </fieldset>}
          {!status && !error && <p>{tr('加载中…')}</p>}
          {error && <p role="alert" className="mt-2 text-xs text-red-500">{error}</p>}
        </SettingsCard>
        <details onToggle={event => setTools(event.currentTarget.open)} className="text-secondary">
          <summary className="cursor-pointer text-[13px] font-medium">
            <Wrench size={14} className="mx-1 inline" />{tr('安装工具与独立插件')}
          </summary>
          {tools && <div className="mt-3"><OptionalTools /></div>}
        </details>
      </>}
    </div>
  );
}
