import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Link2,
  LoaderCircle,
  RefreshCw,
  Server,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { daemonApi, type MemoryHost, type MemoryMachine, type MemoryToolRequest } from '../../api/daemonClient';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../../config/harnesses';
import { tr } from '../../i18n';
import { invokeLocalOpenUrl, isTauriDesktop } from '../../utils/desktopBridge';
import { NodeAppIcon } from '../NodeAppIcon';
import { OptionCardGroup, SelectableChipGroup, SettingsCard } from '../SettingsControls';

const button =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer';
const primary =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium hover:opacity-92 disabled:opacity-50 transition-opacity cursor-pointer';
const field =
  'w-full min-w-0 rounded-lg border border-hairline bg-surface px-3 py-2 text-[13px] text-primary placeholder:text-muted focus:border-accent focus:outline-none';
const guide = 'https://docs.openviking.ai/zh/agents/onboarding';
const consoleUrl = 'https://console.volcengine.com/vikingdb/openviking/region%3Aopenviking%2Bcn-beijing';

interface Props {
  machine: string;
  machines: string[];
  state?: MemoryMachine;
  onChange: (machine: string) => void;
  onStatus: (value?: MemoryMachine) => void;
  preferred?: MemoryHost;
  paused?: boolean;
  onConfigure?: () => void;
  onUseMission?: () => void;
  saving?: boolean;
}

function OfficialLink({ url, label }: { url: string; label: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
      onClick={(event) => {
        if (isTauriDesktop()) {
          event.preventDefault();
          void invokeLocalOpenUrl(url).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
        }
      }}
    >
      <span>{label}</span>
      <ExternalLink size={12} />
    </a>
  );
}

function SetupStep({
  status,
  index,
  title,
  badge,
  children,
}: {
  status: 'done' | 'current' | 'upcoming';
  index: number;
  title: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
}) {
  const isDone = status === 'done';
  const isCurrent = status === 'current';
  return (
    <div
      className={`rounded-xl border p-4 transition-all ${
        isCurrent
          ? 'border-accent bg-surface shadow-[0_2px_10px_rgba(0,0,0,0.04)] ring-1 ring-[var(--accent-border)]/45'
          : isDone
            ? 'border-hairline bg-canvas/55'
            : 'border-dashed border-hairline bg-canvas/30 opacity-85'
      }`}
    >
      <div className="flex gap-3">
        <span
          className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold ${
            isDone
              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              : isCurrent
                ? 'bg-accent'
                : 'bg-elevated text-muted'
          }`}
        >
          {isDone ? <Check size={14} /> : index}
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13.5px] font-semibold leading-snug text-primary">{title}</h3>
              {isCurrent && (
                <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent">
                  {tr('下一步')}
                </span>
              )}
              {isDone && (
                <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                  {tr('已完成')}
                </span>
              )}
            </div>
            {badge}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

function pluginStateTone(status: string): { dot: string; text: string } {
  switch (status) {
    case 'enabled':
      return { dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-300' };
    case 'installed':
      return { dot: 'bg-sky-500', text: 'text-sky-700 dark:text-sky-300' };
    case 'disabled':
      return { dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-300' };
    case 'unknown':
      return { dot: 'bg-rose-500', text: 'text-rose-600 dark:text-rose-400' };
    default:
      return { dot: 'bg-zinc-400 dark:bg-zinc-500', text: 'text-muted' };
  }
}

export function MemoryMachinePanel({
  machine,
  machines,
  state,
  onChange,
  onStatus,
  preferred,
  paused,
  onConfigure,
  onUseMission,
  saving,
}: Props) {
  const [busy, setBusy] = useState<MemoryToolRequest['action'] | 'server' | null>(null);
  const [selected, setSelected] = useState<MemoryHost>();
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<'cloud' | 'custom' | 'local'>('cloud');
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedLocalCmd, setCopiedLocalCmd] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);

  const clients = HARNESS_CLIENTS.filter(
    (client): client is MemoryHost =>
      client !== 'omp' && !!state?.plugins[client] && state.plugins[client] !== 'unavailable',
  );
  const host = [selected, preferred, ...clients].find(
    (id): id is MemoryHost => !!id && clients.includes(id),
  );
  const plugin = host && state?.plugins[host];
  const name = host ? HARNESS_UI_META[host].shortLabel : 'Agent';
  const needsPlugin = plugin === 'missing';
  const installed = plugin === 'enabled' || plugin === 'installed';
  const needsInstall = !state?.hasCli || needsPlugin;
  const ready = installed && state?.hasCli && state.online;
  const pending = !!busy && busy !== 'inspect';
  const states: Record<string, string> = {
    installed: tr('已安装'),
    enabled: tr('已启用'),
    disabled: tr('已禁用'),
    unknown: tr('检测失败'),
    missing: tr('未安装'),
    unavailable: tr('未检测到'),
  };

  async function run(request: MemoryToolRequest) {
    const id = ++sequence.current;
    if (request.action === 'inspect') {
      setKey('');
      setEditing(false);
    }
    setBusy(request.action === 'install' && request.target === 'server' ? 'server' : request.action);
    setError('');
    try {
      const next = await daemonApi.openVikingTools(request);
      if (id !== sequence.current) return;
      if (next?.machine !== machine || !next.plugins) {
        throw new Error(tr('请更新 Muho Server 后再配置长期记忆'));
      }
      onStatus(next);
      if (request.action === 'install') {
        if (request.target === 'server') {
          if (!next.hasServer) setError(tr('安装器已退出，仍未检测到组件。请检查执行机环境。'));
          return;
        }
        const confirmed =
          request.target === 'cli' ||
          ['installed', 'enabled', 'disabled'].includes(next.plugins[request.target] ?? '');
        if (!confirmed || !next.hasCli) {
          setError(tr('安装器已退出，仍未检测到组件。请检查执行机环境。'));
        }
      }
      if (request.action === 'connect' || request.action === 'cloud') {
        setKey('');
        setEndpoint(next.endpoint ?? endpoint);
        setEditing(!next.online);
        if (!next.online) setError(tr('已写入执行机配置，服务暂时不可达。'));
      }
      if (
        request.action === 'inspect' ||
        (request.action === 'install' && !editing && request.target !== 'server')
      ) {
        setEndpoint(next.endpoint ?? '');
        if (!next.endpoint) setProvider('cloud');
        if (request.action === 'inspect' && next.endpoint) {
          const local = next.endpoint === 'http://127.0.0.1:1933';
          const cloud = next.endpoint === 'https://api.vikingdb.cn-beijing.volces.com/openviking';
          setProvider(local ? (next.hasServer ? 'local' : 'cloud') : cloud ? 'cloud' : 'custom');
        }
      }
    } catch (cause) {
      if (id !== sequence.current) return;
      if (request.action === 'inspect') onStatus(undefined);
      if (request.action === 'install') {
        // The installer may have completed only the CLI or only the plugin.
        const partial = await daemonApi
          .openVikingTools({ action: 'inspect', machine })
          .catch(() => undefined);
        if (id !== sequence.current) return;
        if (partial?.machine === machine && partial.plugins) onStatus(partial);
      }
      setError(cause instanceof Error ? cause.message : tr('请求失败，请重试'));
    } finally {
      if (id === sequence.current) setBusy(null);
    }
  }

  useEffect(() => {
    void run({ action: 'inspect', machine });
    return () => {
      sequence.current++;
    };
  }, [machine]);

  const installLabel =
    needsPlugin && !state?.hasCli
      ? tr('安装 ov 和 {0} 插件', name)
      : needsPlugin
        ? tr('安装 {0} 插件', name)
        : tr('安装 OpenViking CLI');
  const refreshing = busy === 'inspect';
  const connecting = busy === 'cloud' || busy === 'connect';
  const machineLabel = machine === 'local' ? tr('Muho Server 所在机器') : machine;
  const example = tr('以后做调研时，聊天里只给我两条结论，详细内容放进报告。');
  const localCmd = 'openviking-server init\nopenviking-server doctor\nopenviking-server';

  const step1Done = Boolean(state?.hasCli && installed);
  const step2Done = Boolean(state?.online && !editing);
  const step1Status: 'done' | 'current' | 'upcoming' = step1Done ? 'done' : 'current';
  const step2Status: 'done' | 'current' | 'upcoming' = step2Done
    ? 'done'
    : state?.hasCli && (step1Done || editing)
      ? 'current'
      : 'upcoming';
  const step3Status: 'done' | 'current' | 'upcoming' = ready && !editing ? 'current' : 'upcoming';

  const readinessPill = (() => {
    if (!state && !error) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-secondary">
          <LoaderCircle className="h-3 w-3 animate-spin" />
          <span>{tr('正在检测执行机…')}</span>
        </span>
      );
    }
    if (!state) return null;
    if (ready) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span>{tr('已就绪')}</span>
        </span>
      );
    }
    if (needsInstall || !installed) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-accent">
          <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          <span>{tr('待安装组件')}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/14 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        <span>{tr('待连接服务')}</span>
      </span>
    );
  })();

  const machineOptions = machines.map((item) => ({
    value: item,
    label: item === 'local' ? tr('Muho Server 所在机器') : item,
    icon: <Server className="h-3.5 w-3.5 text-muted" />,
    title: item === 'local' ? `${tr('Muho Server 所在机器')} (local)` : item,
  }));

  return (
    <div aria-busy={!!busy}>
      <SettingsCard
        icon={<Server className="h-4 w-4" />}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{tr('执行机与记忆插件')}</span>
            {readinessPill}
          </span>
        }
        subtitle={
          machines.length <= 1
            ? `${tr('执行机')} · ${machineLabel}`
            : undefined
        }
        headerAction={
          <button
            type="button"
            title={tr('重新检测')}
            disabled={!!busy}
            className={button}
            onClick={() => void run({ action: 'inspect', machine })}
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            <span>{tr('重新检测')}</span>
          </button>
        }
        noPadding
      >
        {/* Execution Machine direct chip selector (no dropdown) */}
        {machines.length > 1 && (
          <div className="border-b border-hairline bg-canvas/45 px-4 py-3 sm:px-5 space-y-2">
            <div className="text-[11.5px] font-medium text-muted">{tr('执行机')}</div>
            <SelectableChipGroup
              value={machine}
              options={machineOptions}
              onChange={onChange}
              ariaLabel={tr('执行机')}
              disabled={pending}
              size="sm"
              searchThreshold={5}
              searchPlaceholder={tr('搜索执行机…')}
            />
          </div>
        )}

        <div className="p-4 sm:p-5 space-y-3.5 text-[13px] text-secondary">
          {!state && !error && (
            <div className="flex items-center gap-2.5 rounded-xl border border-hairline bg-canvas/50 px-4 py-5 text-[13px] text-muted">
              <LoaderCircle className="h-4 w-4 animate-spin text-accent" />
              <span>{tr('正在检测执行机…')}</span>
            </div>
          )}

          {state && (
            <div className="space-y-3">
              {/* STEP 1: Choose Agent & Install */}
              <SetupStep
                status={step1Status}
                index={1}
                title={tr('选择要记住你偏好的 Agent')}
                badge={
                  state.hasCli ? (
                    <span className="rounded-md border border-hairline bg-canvas px-2 py-0.5 font-mono-code text-[11px] text-muted">
                      OpenViking CLI {state.version ? `v${state.version}` : ''} · {tr('已安装')}
                    </span>
                  ) : null
                }
              >
                {clients.length > 0 && (
                  <div
                    role="radiogroup"
                    aria-label={tr('选择要记住你偏好的 Agent')}
                    className="grid grid-cols-2 sm:grid-cols-3 gap-2"
                  >
                    {clients.map((client) => {
                      const current = state.plugins[client] ?? 'unknown';
                      const active = client === host;
                      const tone = pluginStateTone(current);
                      return (
                        <button
                          key={client}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          aria-pressed={active}
                          disabled={!!busy}
                          onClick={() => {
                            setSelected(client);
                            setError('');
                          }}
                          className={`group relative flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer disabled:opacity-50 ${
                            active
                              ? 'border-accent bg-accent-soft/80 ring-1 ring-[var(--accent-border)]'
                              : 'border-hairline bg-canvas/55 hover:border-strong hover:bg-elevated/45'
                          }`}
                        >
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface">
                            <NodeAppIcon node={{ agent: null, runningApp: client }} className="size-4" />
                          </span>
                          <div className="min-w-0 flex-1 pr-3">
                            <div className="truncate text-[12.5px] font-medium text-primary">
                              {HARNESS_UI_META[client].shortLabel}
                            </div>
                            <div className={`mt-0.5 flex items-center gap-1.5 text-[11px] ${tone.text}`}>
                              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`} />
                              <span className="truncate">{states[current] ?? tr('未知')}</span>
                            </div>
                          </div>
                          {active && (
                            <span
                              aria-hidden="true"
                              className="absolute right-2 top-2 flex h-4 w-4 items-center justify-center rounded-full bg-accent"
                            >
                              <Check className="h-2.5 w-2.5" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!host && (
                  <p className="rounded-lg border border-hairline bg-canvas/50 px-3 py-2.5 text-[12.5px] text-secondary">
                    {tr('这台机器上没有检测到支持的 Agent。请选择其他执行机，或安装 Codex、Claude Code 后重新检测。')}
                  </p>
                )}

                {plugin === 'disabled' && (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-300">
                    {tr('请在 {0} 中启用 openviking-memory，然后重新检测。', name)}
                  </p>
                )}

                {plugin === 'unknown' && (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-300">
                    {tr('无法确认插件状态。请在 {0} 中检查已安装的插件，然后重新检测。', name)}
                  </p>
                )}

                {needsInstall && (
                  <div className="rounded-xl border border-hairline bg-canvas/65 p-3.5 space-y-3">
                    <p className="text-[12px] leading-relaxed text-muted">
                      {tr(
                        '在 {0} 上运行 OpenViking 官方安装器，按需补装 Node.js 和解压工具。系统可能要求管理员授权。',
                        machineLabel,
                      )}{' '}
                      <OfficialLink url={guide} label={tr('官方接入指南')} />
                    </p>
                    <button
                      type="button"
                      className={primary}
                      disabled={!!busy}
                      onClick={() =>
                        void run({
                          action: 'install',
                          machine,
                          target: needsPlugin && host ? host : 'cli',
                          includeCli: needsPlugin && !state.hasCli,
                          withDependencies: true,
                        })
                      }
                    >
                      {busy === 'install' ? (
                        <LoaderCircle size={15} className="animate-spin" />
                      ) : (
                        <Download size={15} />
                      )}
                      <span>{busy === 'install' ? tr('安装中…') : installLabel}</span>
                    </button>
                  </div>
                )}
              </SetupStep>

              {/* STEP 2: Connect Memory Service */}
              <SetupStep
                status={step2Status}
                index={2}
                title={state.online ? tr('服务在线') : tr('连接记忆服务')}
              >
                {!state.hasCli ? (
                  <p className="text-[12px] text-muted">
                    {tr('安装后会自动检查已有连接。有云服务密钥就能直接接入，也可以在这台机器上部署。')}
                  </p>
                ) : state.online && !editing ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                      <span className="min-w-0 break-all font-mono-code text-[12px] text-primary">
                        {state.endpoint ?? tr('执行机当前连接')}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={button}
                      disabled={!!busy}
                      onClick={() => {
                        setEditing(true);
                        setKey('');
                        setError('');
                      }}
                    >
                      {tr('更换连接')}
                    </button>
                  </div>
                ) : (
                  <form
                    className="space-y-3.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (busy) return;
                      void run(
                        provider === 'cloud'
                          ? { action: 'cloud', machine, apiKey: key }
                          : {
                              action: 'connect',
                              machine,
                              endpoint: provider === 'local' ? 'http://127.0.0.1:1933' : endpoint,
                              apiKey: key,
                            },
                      );
                    }}
                  >
                    {state.endpoint && !state.online && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="break-all">
                          {tr('当前连接不可用，检查地址或启动服务后重新检测。')} {state.endpoint}
                        </span>
                      </div>
                    )}

                    <OptionCardGroup<'cloud' | 'custom' | 'local'>
                      ariaLabel={tr('连接记忆服务')}
                      columns={3}
                      value={provider}
                      disabled={!!busy}
                      onChange={(choice) => {
                        setProvider(choice);
                        setKey('');
                        setError('');
                      }}
                      options={[
                        {
                          value: 'cloud',
                          label: tr('火山引擎云服务'),
                          icon: <Cloud className="h-4 w-4" />,
                        },
                        {
                          value: 'custom',
                          label: tr('已有服务地址'),
                          icon: <Link2 className="h-4 w-4" />,
                        },
                        {
                          value: 'local',
                          label: tr('在本机部署'),
                          icon: <Terminal className="h-4 w-4" />,
                        },
                      ]}
                    />

                    {provider === 'custom' && (
                      <label className="block space-y-1.5">
                        <span className="text-[12px] font-medium text-secondary">{tr('服务地址')}</span>
                        <input
                          type="url"
                          required
                          className={field}
                          placeholder="https://ov.example.com"
                          value={endpoint}
                          disabled={!!busy}
                          onChange={(e) => {
                            setEndpoint(e.target.value);
                            setKey('');
                          }}
                        />
                      </label>
                    )}

                    {provider === 'local' && !state.hasServer ? (
                      <div className="rounded-xl border border-hairline bg-canvas/60 p-3.5 space-y-3">
                        <p className="text-[12.5px] leading-relaxed text-secondary">
                          {tr(
                            '在 {0} 安装服务端及所需的 uv 和 Python。启动前需要配置向量模型和提取模型。',
                            machineLabel,
                          )}
                        </p>
                        <button
                          type="button"
                          className={primary}
                          disabled={!!busy}
                          onClick={() =>
                            void run({
                              action: 'install',
                              machine,
                              target: 'server',
                              withDependencies: true,
                            })
                          }
                        >
                          {busy === 'server' ? (
                            <LoaderCircle size={15} className="animate-spin" />
                          ) : (
                            <Download size={15} />
                          )}
                          <span>
                            {busy === 'server' ? tr('安装中…') : tr('安装 OpenViking 服务端')}
                          </span>
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {provider === 'local' && (
                          <div className="rounded-xl border border-hairline bg-canvas/60 p-3.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-[12.5px] text-secondary">
                                {tr('在 {0} 的终端依次执行以下命令，按向导配置向量模型与提取模型。', machineLabel)}
                              </p>
                              <button
                                type="button"
                                className={button}
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(localCmd);
                                    setCopiedLocalCmd(true);
                                    window.setTimeout(() => setCopiedLocalCmd(false), 1600);
                                  } catch {
                                    setError(tr('复制失败'));
                                  }
                                }}
                              >
                                {copiedLocalCmd ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                                <span>{copiedLocalCmd ? tr('已复制') : tr('复制命令')}</span>
                              </button>
                            </div>
                            <pre className="overflow-auto rounded-lg border border-hairline bg-surface p-3 font-mono-code text-[12px] text-primary">
                              {localCmd}
                            </pre>
                            <p className="text-[12px] text-muted">
                              {tr('保持终端运行，然后连接 http://127.0.0.1:1933。')}
                            </p>
                          </div>
                        )}

                        <label className="block space-y-1.5">
                          <span className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-medium text-secondary">
                            <span>User API Key</span>
                            {provider === 'cloud' && (
                              <OfficialLink label={tr('获取 API Key')} url={consoleUrl} />
                            )}
                          </span>
                          <input
                            type="password"
                            autoComplete="new-password"
                            className={field}
                            aria-label="User API Key"
                            required={provider === 'cloud'}
                            value={key}
                            disabled={!!busy}
                            placeholder={
                              provider === 'cloud'
                                ? tr('粘贴火山引擎 OpenViking 用户密钥')
                                : tr('本机免密服务可留空')
                            }
                            onChange={(e) => setKey(e.target.value)}
                          />
                        </label>

                        <p className="text-[12px] text-muted">
                          {tr('连接将保存到 {0} 的 ov 配置。启用的插件会向该服务发送对话。', machineLabel)}
                        </p>

                        <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                          <button type="submit" className={primary} disabled={!!busy}>
                            {connecting && <LoaderCircle size={14} className="animate-spin" />}
                            <span>{connecting ? tr('连接中…') : tr('连接并检查')}</span>
                          </button>
                          {editing && (
                            <button
                              type="button"
                              className={button}
                              disabled={!!busy}
                              onClick={() => {
                                setEditing(false);
                                setKey('');
                                setError('');
                              }}
                            >
                              {tr('取消')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </form>
                )}
              </SetupStep>

              {/* STEP 3: Try Cross-Session Memory */}
              <SetupStep status={step3Status} index={3} title={tr('试试跨会话记忆')}>
                {!ready ? (
                  <p className="text-[12px] text-muted">
                    {tr('插件启用并连接服务后，在同一 Mission 里开两次对话试试。')}
                  </p>
                ) : paused ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-3.5 py-2.5">
                    <span className="text-[12.5px] text-amber-800 dark:text-amber-200">
                      {tr('当前节点记忆已关闭，前往设置')}
                    </span>
                    <button type="button" className={button} onClick={onConfigure}>
                      {tr('配置')}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {onUseMission && (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/35 bg-accent-soft/60 px-3.5 py-2.5">
                        <div className="flex items-start gap-2 min-w-0 flex-1">
                          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                          <p className="text-[12px] leading-relaxed text-primary">
                            {tr(
                              '当前沿用插件设置。按 Mission 记忆可让同一项目的节点共享偏好，并过滤 Muho 内部通信。',
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          className={primary}
                          disabled={saving || !!busy}
                          onClick={onUseMission}
                        >
                          {saving ? tr('保存中…') : tr('启用 Mission 记忆')}
                        </button>
                      </div>
                    )}

                    <p className="text-[12.5px] text-secondary">
                      {tr('重启 {0}，按提示信任 OpenViking Hooks。在节点终端直接告诉它：', name)}
                    </p>

                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft/55 px-3.5 py-3 text-primary">
                      <blockquote className="min-w-0 flex-1 text-[13px] font-medium leading-relaxed">
                        “{example}”
                      </blockquote>
                      <button
                        type="button"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-accent/35 bg-surface px-2.5 py-1.5 text-[12px] font-medium text-accent hover:bg-elevated transition-colors cursor-pointer"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(example);
                            setCopied(true);
                            window.setTimeout(() => setCopied(false), 1800);
                          } catch {
                            setError(tr('复制失败'));
                          }
                        }}
                      >
                        {copied ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
                        <span>{copied ? tr('已复制') : tr('复制')}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-secondary">
                      <p>{tr('正常退出并等待同步。在同一 Mission 新开会话，问“我希望怎么收到调研结果？”')}</p>
                      <OfficialLink url={guide} label={tr('官方接入指南')} />
                    </div>
                  </div>
                )}
              </SetupStep>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-[12.5px] text-rose-600 dark:text-rose-400"
            >
              <span>{error}</span>
              <OfficialLink url={guide} label={tr('官方接入指南')} />
            </div>
          )}
        </div>
      </SettingsCard>
    </div>
  );
}
