import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Leaf, Loader2, Settings2 } from 'lucide-react';
import { daemonApi, type DaemonMachineInfo } from '../../api/daemonClient';
import type { OverleafConfig, OverleafBinding } from '../../types/muho';
import { getLocale, tr } from '../../i18n';
import { buildMachineSelectOptions } from '../../utils/machineOptions';
import { DirectoryPicker } from '../DirectoryPicker';
import { Select, type SelectOption } from '../Select';
import './binding.css';

export function paperConfig(binding?: OverleafBinding | null): OverleafConfig | null {
  if (!binding) return null;
  const { projectUrl, machine, directory, nodeId, intervalMinutes, autoSync } = binding;
  return { projectUrl, machine, directory, nodeId, intervalMinutes, autoSync };
}

export function normalizePaper(config: OverleafConfig, id: string): OverleafConfig {
  const projectUrl = config.projectUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(projectUrl);
  } catch {
    throw new Error(tr('请填写 Overleaf 项目链接'));
  }
  const cloud = parsed.hostname === 'overleaf.com' || parsed.hostname.endsWith('.overleaf.com');
  if (parsed.username || parsed.password || parsed.search || parsed.hash ||
      !/^\/project\/[0-9a-fA-F]{24}\/?$/.test(parsed.pathname) ||
      (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(parsed.hostname))) ||
      (cloud && parsed.origin !== 'https://www.overleaf.com')) {
    throw new Error(tr('请使用项目编辑页地址'));
  }
  return {
    projectUrl:parsed.href.replace(/\/$/,''), machine:config.machine,
    directory: config.directory.trim() || '~/Research/' + id + '/paper',
    nodeId: config.nodeId?.trim() || undefined,
    intervalMinutes:config.intervalMinutes, autoSync:config.autoSync,
  };
}

// Only the execution machine knows which self-hosted instance is configured.
// Reuse an explicit project check in this form. Binding still validates access on the server.
export function usePaperVerification(binding?: OverleafBinding | null) {
  const checked = useRef<OverleafConfig | null>(binding?.state === 'ready' ? binding : null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function verify(config: OverleafConfig, login: boolean, signal: AbortSignal, directory?: string) {
    checked.current = null;
    const result = await daemonApi.verifyPaper(config.projectUrl, config.machine, login, signal, directory);
    signal.throwIfAborted();
    if (!result?.name) throw new Error(tr('项目验证失败'));
    checked.current = config;
    return result;
  }

  async function beforeSubmit(config: OverleafConfig) {
    if (new URL(config.projectUrl).origin === 'https://www.overleaf.com') return;
    if (checked.current?.projectUrl === config.projectUrl && checked.current.machine === config.machine) return;
    const controller = new AbortController();
    pending.current = controller;
    try {
      await verify(config, false, controller.signal);
    } finally {
      pending.current = null;
    }
  }

  return { verify, beforeSubmit };
}

interface Props {
  id: string;
  binding?: OverleafBinding | null;
  machines?: DaemonMachineInfo[];
  config: OverleafConfig | null;
  change: (config: OverleafConfig | null) => void;
  verify: ReturnType<typeof usePaperVerification>['verify'];
  disabled: boolean;
  live: boolean;
}

const CHECK_INTERVALS = [0, 5, 15, 30, 60] as const;

export function PaperBindingFields({ id, binding, machines = [], config, change, verify, disabled, live }: Props) {
  const [advanced, setAdvanced] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const previous = useRef(config);
  const target = config?.machine?.trim() || 'local';
  const projectUrl = config?.projectUrl;
  const enabled = !!config;
  const locale = getLocale();
  const machineOptions = useMemo<SelectOption[]>(
    () => buildMachineSelectOptions({ machines, currentMachine: target }),
    [locale, machines, target],
  );
  const intervalOptions = useMemo<SelectOption[]>(() => {
    const base = CHECK_INTERVALS.map((value) => ({
      value: String(value),
      label: value ? tr('每 {0} 分钟检查', value) : tr('手动检查'),
    }));
    const current = config?.intervalMinutes;
    if (current !== undefined && !CHECK_INTERVALS.includes(current as (typeof CHECK_INTERVALS)[number])) {
      base.push({
        value: String(current),
        label: current ? tr('每 {0} 分钟检查', current) : tr('手动检查'),
      });
    }
    return base;
  }, [locale, config?.intervalMinutes]);

  useEffect(() => {
    setError('');
    setStatus('');
    setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [projectUrl, target, config?.directory, id]);

  async function connect(login: boolean) {
    if (!config || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const project = normalizePaper(config, id);
      const result = await verify(project, login, controller.signal, project.directory);
      const count = result.different?.length ?? 0;
      if (!controller.signal.aborted) {
        setStatus(count ? result.name + ' · ' + tr('保留 {0} 份本地修改', count) : result.name);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : tr('项目验证失败'));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function toggle() {
    if (config) {
      previous.current = config;
      change(null);
    } else {
      change(previous.current ?? paperConfig(binding) ?? {
        projectUrl: '', machine: 'local', directory: '', intervalMinutes: 15, autoSync: false,
      });
    }
  }

  function handleMachineChange(nextMachine: string) {
    if (!config) return;
    const trimmed = nextMachine.trim();
    if (!trimmed || trimmed === target) return;
    change({ ...config, machine: trimmed, directory: '' });
  }

  const defaultDirPlaceholder = '~/Research/' + (id || 'mission') + '/paper';

  return <fieldset className="paper-link" disabled={disabled}>
    <label className="paper-link-toggle">
      <Leaf size={19} aria-hidden />
      <span>{tr('绑定 Overleaf 项目')}
        <small>{enabled ? tr('LaTeX 编辑、PDF 预览与同步') : tr('可稍后绑定')}</small>
      </span>
      <input type="checkbox" role="switch" aria-label={tr('绑定 Overleaf 项目')}
        checked={enabled} onChange={toggle} disabled={!live}/>
    </label>
    {!live && <small>{tr('连接 Muho Server 后可绑定')}</small>}
    {binding && !enabled && <small>{tr('保存后停止同步，保留本地稿和节点')}</small>}
    {config && <>
      <div className="paper-link-row">
        <input aria-label={tr('项目链接')} type="url" required autoComplete="off" spellCheck={false}
          placeholder="https://www.overleaf.com/project/…" value={config.projectUrl}
          onChange={event => change({ ...config, projectUrl: event.target.value })}/>
        {busy ? <button type="button" className="paper-link-action" onClick={() => pending.current?.abort()}><Loader2 className="animate-spin" size={14}/>{tr('取消')}</button>
          : <button type="button" className="paper-link-action" onClick={() => void connect(false)} disabled={!live || !projectUrl}>{tr('验证项目')}</button>}
      </div>
      {status && <div className="paper-link-ok"><Check size={14}/>{status}</div>}
      {error && <small role="alert">{error}</small>}
      {binding?.error && !status && !error && <small role="alert">{binding.error}</small>}
      <div className="paper-link-target-row">
        <Select
          size="md"
          mono
          searchable
          ariaLabel={tr('执行机')}
          disabled={disabled}
          value={target}
          options={machineOptions}
          onChange={handleMachineChange}
          minMenuWidth={220}
          className="w-full h-9 paper-link-select"
        />
        <DirectoryPicker
          selectOnNavigate={false}
          size="md"
          ariaLabel={tr('论文目录')}
          value={config.directory}
          machine={target}
          liveMode={live}
          disabled={disabled}
          allowClear
          placeholder={defaultDirPlaceholder}
          onChange={(directory) => change({ ...config, directory })}
          className="paper-link-dir"
        />
      </div>
      <div className="paper-link-meta">
        <small>{binding ? tr('关联节点') : tr('自动创建节点')} <code>{config.nodeId || 'ol-maintainer'}</code></small>
        {target === 'local' && !busy && (
          <button
            disabled={!projectUrl}
            type="button"
            className="paper-link-inline-btn"
            title={tr('在执行机打开独立登录窗口')}
            onClick={() => void connect(true)}
          >
            {tr('登录 Overleaf')}
          </button>
        )}
      </div>
      <button type="button" aria-expanded={advanced} className="paper-link-advanced" onClick={() => setAdvanced(!advanced)}>
        <Settings2 size={14}/>{tr('同步设置')}<span>{config.intervalMinutes ? tr('每 {0} 分钟检查', config.intervalMinutes) : tr('手动检查')}</span>
        <ChevronRight size={15} className={advanced ? 'rotate-90' : ''}/>
      </button>
      {advanced && <div className="paper-link-options">
        <div className="paper-link-options-row">
          <input aria-label={tr('维护节点 ID')} placeholder="ol-maintainer" value={config.nodeId ?? ''}
            onChange={e => change({ ...config, nodeId: e.target.value })}/>
          <Select
            size="md"
            searchable={false}
            ariaLabel={tr('检查远端')}
            disabled={disabled}
            value={String(config.intervalMinutes)}
            options={intervalOptions}
            onChange={(nextValue) => {
              const intervalMinutes = Number(nextValue);
              change({ ...config, intervalMinutes, autoSync: intervalMinutes > 0 && config.autoSync });
            }}
            minMenuWidth={180}
            className="w-full h-9 paper-link-select"
          />
        </div>
        {!!config.intervalMinutes && <label className="paper-link-row">
          <input type="checkbox" checked={config.autoSync} onChange={e => change({ ...config, autoSync: e.target.checked })}/>
          {tr('允许定时同步已批准的版本')}
        </label>}
      </div>}
    </>}
  </fieldset>;
}
