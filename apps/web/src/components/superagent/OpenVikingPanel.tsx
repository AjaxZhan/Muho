import { tr, getLocale } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import {
  Brain,
  ChevronDown,
  ChevronRight,
  EyeOff,
  FolderKanban,
  Globe,
  RefreshCw,
  Save,
  SlidersHorizontal,
} from 'lucide-react';
import type { Mission } from '../../types/muho';
import { ToggleSwitch } from '../ToggleSwitch';
import {
  MultiSelectTagList,
  OptionCardGroup,
  SegmentedControl,
  SettingsCard,
  SettingsPageHeader,
  SettingsRow,
} from '../SettingsControls';
import { MemoryMachinePanel } from './MemoryMachinePanel';
import { MemoryLocations } from './MemoryLocations';
import {
  daemonApi,
  type MemoryMachine,
  type OpenVikingSettings,
  type OpenVikingStatus,
} from '../../api/daemonClient';

const field =
  'mt-1.5 w-full rounded-lg border border-hairline bg-canvas/60 px-3 py-2 text-[13px] text-primary placeholder:text-muted focus:border-accent focus:outline-none';
const button =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12.5px] font-medium text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer';

export function OpenVikingPanel({
  missions,
  initialMission,
  connected = true,
}: {
  missions: Pick<Mission, 'id' | 'name' | 'nodes'>[];
  initialMission?: string;
  connected?: boolean;
}) {
  const advancedSectionRef = useRef<HTMLDivElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [machine, setMachine] = useState('local');
  const [machines, setMachines] = useState(['local']);
  const [machineState, setMachineState] = useState<MemoryMachine>();
  const [chosen, setChosen] = useState(initialMission);
  useEffect(() => {
    setChosen(initialMission);
  }, [initialMission]);

  const current = missions.find((item) => item.id === chosen) ?? missions[0];
  const mission = current?.id ?? '';
  const preferred = current?.nodes?.find(
    (node) => node.hc?.machine === machine && node.agent,
  )?.agent?.client;

  function showSettings() {
    setAdvancedOpen(true);
    window.requestAnimationFrame(() => {
      advancedSectionRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  const [status, setStatus] = useState<OpenVikingStatus>();
  const [draft, setDraft] = useState<OpenVikingSettings>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [quickSetup, setQuickSetup] = useState(false);
  const [error, setError] = useState('');

  function load(value: OpenVikingStatus) {
    if (
      !value?.revision ||
      !value.endpoint ||
      (value.missions !== null && !Array.isArray(value.missions))
    ) {
      setError(tr('请更新 Muho Server 后再配置长期记忆'));
      return;
    }
    const { enabled, revision, endpoint, missions: scopedMissions } = value;
    setStatus(value);
    setDraft({ enabled, revision, endpoint, missions: scopedMissions, plugin: value.plugin });
  }

  useEffect(() => {
    if (!connected) return;
    let mounted = true;
    daemonApi
      .listMachines()
      .then((result) => {
        if (mounted && Array.isArray(result?.machines)) {
          setMachines([...new Set(['local', ...result.machines.map((item) => item.name)])]);
        }
      })
      .catch(() => {
        if (mounted) setError(tr('无法读取执行机列表'));
      });
    daemonApi
      .getOpenViking()
      .then((value) => {
        if (mounted) load(value);
      })
      .catch(() => {
        if (mounted) setError(tr('无法读取长期记忆配置'));
      });
    return () => {
      mounted = false;
    };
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
          load(
            await daemonApi.saveOpenViking({
              ...draft,
              ...(action === 'enableMission' && {
                plugin: { scope: 'mission' as const, filter: true, userOnly: true },
              }),
              missions: draft.missions?.length === 0 ? status?.missions ?? null : draft.missions,
            }),
          );
          setFeedback(
            action === 'enableMission'
              ? tr('已启用 Mission 记忆，重启 Agent 后生效。')
              : tr('配置已保存'),
          );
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
  const dirty =
    !!draft &&
    !!status &&
    (draft.endpoint !== status.endpoint ||
      draft.apiKey !== undefined ||
      draft.enabled !== status.enabled ||
      JSON.stringify(draft.missions) !== JSON.stringify(status.missions) ||
      JSON.stringify(draft.plugin) !== JSON.stringify(status.plugin));
  const managed = policy?.scope === 'mission' || policy?.scope === 'shared';
  const canReuse = status?.hasKey && status.endpoint === draft?.endpoint;
  const currentUrl = machineState?.machine === machine ? machineState.endpoint : undefined;

  const scopeBadgeLabel = (() => {
    switch (policy?.scope) {
      case 'mission':
        return tr('Mission 记忆');
      case 'shared':
        return tr('共享记忆');
      case 'off':
        return tr('关闭受管会话自动记忆');
      default:
        return tr('沿用插件配置');
    }
  })();

  const allMissionTagOptions = [
    ...new Set([...missions.map((m) => m.id), ...(selected ?? [])]),
  ].map((id) => {
    const found = missions.find((m) => m.id === id);
    return {
      value: id,
      label: found?.name || id,
      sublabel: found?.name && found.name !== id ? id : undefined,
      title: found?.name && found.name !== id ? `${found.name} · ${id}` : id,
    };
  });

  return (
    <div className="space-y-5">
      <SettingsPageHeader
        title={tr('记忆')}
        badge={
          <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-secondary">
            <Brain className="h-3.5 w-3.5 text-accent" />
            <span>OpenViking</span>
          </span>
        }
        description={tr(
          '跨会话记住你的工作偏好与 Mission 上下文，支持多执行机安装与目录直达。',
        )}
        actions={
          connected && (!status || error) ? (
            <button
              type="button"
              className={button}
              disabled={busy || dirty}
              onClick={() => void run('refresh')}
            >
              <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />
              <span>{tr('刷新')}</span>
            </button>
          ) : undefined
        }
      />

      {!connected && (
        <SettingsCard>
          <p className="text-[13px] text-muted">{tr('连接 Muho Server 后可配置记忆。')}</p>
        </SettingsCard>
      )}

      {connected && (
        <>
          <MemoryMachinePanel
            key={machine}
            machine={machine}
            machines={machines}
            state={machineState}
            preferred={preferred === 'omp' ? undefined : preferred}
            paused={
              status?.plugin?.scope === 'off' ||
              (!!status?.missions &&
                !!mission &&
                status.plugin?.scope !== 'inherit' &&
                !status.missions.includes(mission))
            }
            onConfigure={showSettings}
            saving={busy}
            onUseMission={
              !dirty &&
              !status?.invalid &&
              status?.plugin?.scope === 'inherit' &&
              (!status.missions || status.missions.includes(mission))
                ? () => void run('enableMission')
                : undefined
            }
            onChange={(name) => {
              setMachine(name);
              setMachineState(undefined);
            }}
            onStatus={setMachineState}
          />

          {quickSetup && feedback && (
            <div
              role="status"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-[13px] text-emerald-700 dark:text-emerald-300"
            >
              {feedback}
            </div>
          )}

          {status && (machineState?.online || status.enabled || managed) && (
            <MemoryLocations
              key={mission}
              missions={missions}
              mission={mission}
              status={status}
              machine={machine}
              onChange={setChosen}
              pluginUrl={currentUrl}
            />
          )}

          {status?.invalid && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[13px] text-rose-600 dark:text-rose-400"
            >
              {tr('请修复 Server 上的 openviking.json 并重启。')}
            </div>
          )}

          {draft && status && !status.invalid && (
            <div ref={advancedSectionRef}>
              <SettingsCard noPadding highlighted={dirty}>
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 text-left hover:bg-elevated/40 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-elevated/80 text-secondary">
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-primary">
                        {tr('更多设置：记忆范围、消息过滤和 Muho Bot')}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {policy && (
                          <span className="rounded-md bg-elevated px-2 py-0.5 text-[11px] text-secondary">
                            {scopeBadgeLabel}
                          </span>
                        )}
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] ${
                            draft.enabled
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-elevated text-muted'
                          }`}
                        >
                          {draft.enabled ? tr('Bot 已启用') : tr('Bot 未启用')}
                        </span>
                        {dirty && (
                          <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            {tr('未保存更改')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className="text-muted shrink-0">
                    {advancedOpen ? (
                      <ChevronDown className="h-4 w-4" />
                    ) : (
                      <ChevronRight className="h-4 w-4" />
                    )}
                  </span>
                </button>

                {advancedOpen && (
                  <fieldset
                    className="border-t border-hairline text-[13px] text-secondary divide-y divide-hairline"
                    disabled={busy}
                  >
                    {/* Node memory policy */}
                    {policy && (
                      <div className="p-4 sm:p-5 space-y-4">
                        <div className="flex items-center gap-2">
                          <SlidersHorizontal size={15} className="text-muted" />
                          <h3 className="text-[13.5px] font-semibold text-primary">
                            {tr('节点记忆')}
                          </h3>
                        </div>

                        <div className="space-y-2">
                          <div className="text-[12px] font-medium text-secondary">
                            {tr('插件作用域')}
                          </div>
                          <OptionCardGroup<typeof policy.scope>
                            ariaLabel={tr('插件作用域')}
                            columns={2}
                            value={policy.scope}
                            disabled={busy}
                            onChange={(scope) => edit({ plugin: { ...policy, scope } })}
                            options={[
                              {
                                value: 'inherit',
                                label: tr('沿用插件配置'),
                                description: tr('自动跟随当前终端和插件配置'),
                                icon: <SlidersHorizontal className="h-4 w-4" />,
                              },
                              {
                                value: 'mission',
                                label: tr('个人偏好 + 当前 Mission'),
                                description: tr('记录个人偏好并按当前 Mission 隔离记忆'),
                                icon: <FolderKanban className="h-4 w-4" />,
                              },
                              {
                                value: 'shared',
                                label: tr('个人偏好 + 跨 Mission 共享'),
                                description: tr('记录个人偏好并在所有 Mission 间共享经验'),
                                icon: <Globe className="h-4 w-4" />,
                              },
                              {
                                value: 'off',
                                label: tr('关闭受管会话自动记忆'),
                                description: tr('暂停受管 Agent 会话的自动采集与召回'),
                                icon: <EyeOff className="h-4 w-4" />,
                              },
                            ]}
                          />
                        </div>

                        {policy.scope === 'inherit' && (
                          <p className="text-[12px] text-muted">
                            {tr('选择 Mission 或共享模式，可过滤节点通信并定位记忆目录。')}
                          </p>
                        )}

                        {managed && (
                          <div className="rounded-xl border border-hairline bg-canvas/50 divide-y divide-hairline">
                            <SettingsRow
                              className="px-4 py-3"
                              title={tr('过滤 Muho 内部通信')}
                              description={tr(
                                '跳过节点信封和整批投递，保留直接在终端输入的消息。',
                              )}
                              control={
                                <ToggleSwitch
                                  label={tr('过滤 Muho 内部通信')}
                                  checked={policy.filter}
                                  onChange={(filter) => edit({ plugin: { ...policy, filter } })}
                                />
                              }
                            />
                            <SettingsRow
                              className="px-4 py-3"
                              title={tr('仅采集用户输入')}
                              control={
                                <ToggleSwitch
                                  label={tr('仅采集用户输入')}
                                  checked={policy.userOnly}
                                  onChange={(userOnly) =>
                                    edit({ plugin: { ...policy, userOnly } })
                                  }
                                />
                              }
                            />
                          </div>
                        )}

                        <p className="text-[12px] leading-relaxed text-muted">
                          {tr('适用于各执行机上新启动或重启的受管 Agent。插件使用该机的 ov 连接。')}
                        </p>
                      </div>
                    )}

                    {/* Muho Bot memory */}
                    <div className="p-4 sm:p-5 space-y-3.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Brain size={15} className="text-muted" />
                          <h3 className="text-[13.5px] font-semibold text-primary">
                            {tr('Muho Bot 记忆')}
                          </h3>
                          <button
                            type="button"
                            title={tr('重新读取配置和同步状态')}
                            disabled={busy || dirty}
                            onClick={() => void run('refresh')}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary disabled:opacity-45 cursor-pointer"
                          >
                            <RefreshCw size={12.5} className={busy ? 'animate-spin' : ''} />
                          </button>
                        </div>
                        <ToggleSwitch
                          label={tr('Muho Bot 记忆')}
                          checked={draft.enabled}
                          onChange={(enabled) => edit({ enabled })}
                        />
                      </div>

                      {draft.enabled && (
                        <div className="space-y-3 pt-1">
                          <div className="rounded-xl border border-hairline bg-canvas/50 px-3.5 py-2.5 space-y-1 text-[12px] leading-relaxed text-muted">
                            <p>
                              {tr(
                                '从启用起，Muho Server 会将所选范围内的查询、已处理的用户消息和验收结论脱敏后发送给 OpenViking 及其配置的模型。',
                              )}
                            </p>
                            <p>
                              {tr('更换地址或密钥将使用独立的记忆空间。关闭后保留已有记忆并暂停同步。')}
                            </p>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="block">
                              <span className="text-[12px] font-medium text-secondary">
                                {tr('服务地址（从 Muho Server 访问）')}
                              </span>
                              <input
                                className={field}
                                type="url"
                                value={draft.endpoint}
                                onChange={(event) =>
                                  edit({ endpoint: event.target.value, apiKey: undefined })
                                }
                              />
                            </label>

                            <label className="block">
                              <span className="text-[12px] font-medium text-secondary">API Key</span>
                              <input
                                type="password"
                                autoComplete="new-password"
                                className={field}
                                value={draft.apiKey ?? ''}
                                placeholder={
                                  canReuse && draft.apiKey === undefined
                                    ? tr('已保存，留空沿用')
                                    : tr('本机免密服务可留空')
                                }
                                onChange={(event) =>
                                  edit({ apiKey: event.target.value || undefined })
                                }
                              />
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            <button
                              type="button"
                              className={button}
                              disabled={selected?.length === 0}
                              onClick={() => void run('test')}
                            >
                              {tr('测试连接')}
                            </button>
                            {canReuse && (
                              <button
                                className="text-[12px] text-muted hover:text-primary cursor-pointer"
                                type="button"
                                onClick={() =>
                                  edit({ apiKey: draft.apiKey === '' ? undefined : '' })
                                }
                              >
                                {draft.apiKey === ''
                                  ? tr('保存时清除密钥 · 撤销')
                                  : tr('清除已保存的密钥')}
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {status.enabled && (
                        <div className="rounded-xl border border-hairline bg-canvas/55 px-3.5 py-2.5 space-y-1 text-[12px] text-muted">
                          <p>
                            {tr('待同步')} {status.pending} {tr('条 ·')}{' '}
                            {status.lastSync
                              ? tr('最近同步 ') + new Date(status.lastSync).toLocaleString(getLocale())
                              : tr('等待首次同步')}
                          </p>
                          {status.recallError && (
                            <p className="text-amber-700 dark:text-amber-300">
                              {tr('检索暂不可用，当前使用本地历史')}
                            </p>
                          )}
                          {status.syncError && (
                            <p className="text-rose-600 dark:text-rose-400">{status.syncError}</p>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Memory scope (SegmentedControl + MultiSelectTagList, no dropdown) */}
                    {(managed || draft.enabled) && (
                      <div className="p-4 sm:p-5 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                          <span className="text-[13.5px] font-semibold text-primary">
                            {tr('记忆范围')}
                          </span>
                          <SegmentedControl<'all' | 'selected'>
                            ariaLabel={tr('记忆范围')}
                            size="sm"
                            wrap
                            value={selected === null ? 'all' : 'selected'}
                            onChange={(next) =>
                              edit({ missions: next === 'all' ? null : [] })
                            }
                            options={[
                              {
                                value: 'all',
                                label: tr('全部 Mission 和未指定项目的对话'),
                              },
                              {
                                value: 'selected',
                                label: tr('仅指定 Mission'),
                              },
                            ]}
                          />
                        </div>

                        {Array.isArray(selected) && (
                          <MultiSelectTagList
                            ariaLabel={tr('记忆范围')}
                            values={selected}
                            options={allMissionTagOptions}
                            onChange={(nextMissions) => edit({ missions: nextMissions })}
                            disabled={busy}
                            searchPlaceholder={tr('搜索 Mission…')}
                            emptyText={tr('暂无 Mission')}
                          />
                        )}
                      </div>
                    )}

                    {/* Sticky Save Footer */}
                    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 bg-surface/95 backdrop-blur-sm px-4 py-3 sm:px-5">
                      <div className="min-w-0 text-[12px] text-secondary">
                        {!quickSetup && feedback ? (
                          <span role="status" className="text-emerald-700 dark:text-emerald-300">
                            {feedback}
                          </span>
                        ) : dirty ? (
                          <span className="text-amber-700 dark:text-amber-300">
                            {tr('未保存更改')}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {dirty && (
                          <button
                            type="button"
                            className={button}
                            onClick={() => {
                              load(status);
                              setError('');
                              setFeedback('');
                            }}
                          >
                            {tr('取消')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-92 disabled:opacity-45 transition-opacity cursor-pointer"
                          disabled={
                            !dirty || ((managed || draft.enabled) && selected?.length === 0)
                          }
                          onClick={() => void run('save')}
                        >
                          <Save className="h-3.5 w-3.5" />
                          <span>{busy ? tr('保存中…') : tr('保存')}</span>
                        </button>
                      </div>
                    </div>
                  </fieldset>
                )}
              </SettingsCard>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-[13px] text-rose-600 dark:text-rose-400"
            >
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
