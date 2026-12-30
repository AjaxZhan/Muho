import { tr } from '../i18n';
import React, { useEffect, useState } from 'react';
import {
  Check,
  FileText,
  GraduationCap,
  Layers,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../config/harnesses';
import {
  GlobalModelProfile,
  HarnessClient,
  KnowledgeLink,
  Mission,
  MissionRecoveryConfig,
  MissionSchedulerConfig,
  MissionTemplate,
  type OverleafConfig,
  normalizeMissionTemplate,
} from '../types/muho';
import { daemonApi, type DaemonMachineInfo } from '../api/daemonClient';
import { normalizePaper, paperConfig, PaperBindingFields, usePaperVerification } from './overleaf/PaperBindingFields';
import { ModelEffortFields } from './ModelEffortPicker';

export interface EditMissionPayload {
  name: string;
  template: MissionTemplate;
  overleaf?: OverleafConfig | null;
  status: 'active' | 'paused';
  background: string;
  knowledge: KnowledgeLink[];
  scheduler: MissionSchedulerConfig;
  recovery: MissionRecoveryConfig;
  notify_nodes: boolean;
  dispatcher_client?: HarnessClient;
  dispatcher_model?: string;
  dispatcher_effort?: string;
}

interface EditMissionModalProps {
  mission: Mission;
  liveMode?: boolean;
  machines?: DaemonMachineInfo[];
  onSave: (payload: EditMissionPayload) => Promise<void> | void;
  onClose: () => void;
}

export const EditMissionModal: React.FC<EditMissionModalProps> = ({
  mission,
  liveMode = false,
  machines,
  onSave,
  onClose,
}) => {
  const [tab, setTab] = useState<'basic' | 'automation'>('basic');
  const [name, setName] = useState(mission.name);
  const [template, setTemplate] = useState<MissionTemplate>(
    normalizeMissionTemplate(mission.template),
  );
  const [status, setStatus] = useState<'active' | 'paused'>(mission.status ?? 'active');
  const [paper, setPaper] = useState(() => mission.template === 'research' ? paperConfig(mission.overleaf) : null);
  const verification = usePaperVerification(mission.overleaf);
  const [saveError, setSaveError] = useState('');
  const [background, setBackground] = useState(mission.background);
  const [knowledge, setKnowledge] = useState<KnowledgeLink[]>(mission.knowledge ?? []);
  const [notifyNodes, setNotifyNodes] = useState(false);

  // Separate `scheduler` & `recovery` blocks per ADR-0007 D1
  const [schedulerEnabled, setSchedulerEnabled] = useState(mission.scheduler?.enabled ?? false);
  const [dispatcherNode, setDispatcherNode] = useState(
    mission.scheduler?.dispatcher_node ?? 'dispatcher',
  );
  const [dispatcherClient, setDispatcherClient] = useState<HarnessClient>(
    mission.nodes.find((n) => n.agent?.client)?.agent?.client ?? 'codex',
  );
  const [dispatcherModel, setDispatcherModel] = useState('');
  const [dispatcherEffort, setDispatcherEffort] = useState('');
  const [catalogModels, setCatalogModels] = useState<GlobalModelProfile[]>([]);
  const [maxConcurrent, setMaxConcurrent] = useState(
    mission.scheduler?.max_concurrent_nodes ?? 3,
  );
  const [maxRework, setMaxRework] = useState(mission.scheduler?.max_rework_rounds ?? 2);

  const [recoveryAutoResume, setRecoveryAutoResume] = useState(
    mission.recovery?.auto_resume ?? false,
  );
  const [recoveryMaxAttempts, setRecoveryMaxAttempts] = useState(
    mission.recovery?.max_attempts ?? 3,
  );
  const [saving, setSaving] = useState(false);

  const targetDispatcherId = dispatcherNode.trim() || 'dispatcher';
  const existingDispatcher = mission.nodes.find((n) => n.id === targetDispatcherId);

  useEffect(() => {
    if (!liveMode) return;
    let cancelled = false;
    daemonApi
      .listModels()
      .then((res) => {
        if (cancelled) return;
        setCatalogModels(res.models ?? []);
        if (res.dispatcher_defaults) {
          setDispatcherClient(res.dispatcher_defaults.client);
          setDispatcherModel(res.dispatcher_defaults.model ?? '');
          setDispatcherEffort(res.dispatcher_defaults.effort ?? '');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [liveMode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaveError('');
    setSaving(true);
    try {
      const canBind = template === 'research' && status === 'active';
      const next = canBind && paper ? normalizePaper(paper, mission.id) : null;
      const changed = JSON.stringify(next) !== JSON.stringify(paperConfig(mission.overleaf));
      if (next) await verification.beforeSubmit(next);
      await onSave({
        name: name.trim(),
        template,
        ...(canBind && (changed || (next && mission.overleaf?.state !== 'ready'))
          ? { overleaf: next } : {}),
        status,
        background,
        knowledge: knowledge.filter((k) => k.name.trim() && k.location.trim()),
        scheduler: {
          enabled: schedulerEnabled,
          dispatcher_node: targetDispatcherId,
          max_concurrent_nodes: Math.max(1, Number(maxConcurrent) || 1),
          max_rework_rounds: Math.max(0, Number(maxRework) || 0),
        },
        recovery: {
          auto_resume: recoveryAutoResume,
          max_attempts: Math.max(1, Number(recoveryMaxAttempts) || 1),
        },
        notify_nodes: notifyNodes,
        ...(schedulerEnabled && !existingDispatcher
          ? {
              dispatcher_client: dispatcherClient,
              ...(dispatcherModel.trim() ? { dispatcher_model: dispatcherModel.trim() } : {}),
              ...(dispatcherEffort ? { dispatcher_effort: dispatcherEffort } : {}),
            }
          : {}),
      });
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : tr('更新 Mission 失败'));
      setTab('basic');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape' && !saving) {
          e.preventDefault();
          onClose();
        }
      }}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr('编辑 Mission')}
        className="flex w-full max-w-2xl flex-col rounded-xl border border-strong bg-surface shadow-xl overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div>
            <h2 className="text-[15.5px] font-semibold text-primary">
              {tr('编辑 Mission ·')} <span className="font-mono-code">{mission.id}</span>
            </h2>
            <p className="text-[12px] text-muted mt-0.5">
              {tr('修改会保留注释原子写回 mission.yaml 并同步 SQLite（Mission ID 不可变）')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two Tabs */}
        <div className="flex items-center gap-1 border-b border-hairline bg-rail/50 px-5 pt-2">
          <button
            type="button"
            onClick={() => setTab('basic')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] font-medium transition-colors cursor-pointer ${
              tab === 'basic'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-primary'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{tr('基础信息与知识库')}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('automation')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] font-medium transition-colors cursor-pointer ${
              tab === 'automation'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-primary'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{tr('自动调度与恢复')}</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col max-h-[75vh]">
          <div className="flex-1 overflow-y-auto p-5 space-y-4" inert={saving}>
            {tab === 'basic' ? (
              <>
                <fieldset className="muho-template-compact">
                  <legend>{tr('Mission 模板')}</legend>
                  {(
                    [
                      {
                        id: 'general',
                        label: tr('通用'),
                        detail: tr('日常任务与多智能体协作'),
                        Icon: Layers,
                      },
                      {
                        id: 'research',
                        label: tr('科研'),
                        detail: tr('实验协作与论文写作'),
                        Icon: GraduationCap,
                      },
                    ] as const
                  ).map(({ id, label, detail, Icon }) => {
                    const checked = template === id;
                    return (
                      <label key={id} className="muho-template-compact-card">
                        <input
                          type="radio"
                          name="edit-mission-template"
                          value={id}
                          aria-label={label}
                          checked={checked}
                          onChange={() => setTemplate(id)}
                        />
                        <div className="flex items-center gap-2">
                          <Icon className="h-4 w-4 shrink-0 text-secondary" />
                          <span className="text-[13.5px] font-semibold text-primary">{label}</span>
                          <span className="flex-1" />
                          <span className="muho-template-compact-check" aria-hidden="true">
                            {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                          </span>
                        </div>
                        <span className="mt-1.5 block text-[11.5px] leading-snug text-muted">
                          {detail}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
                {template === 'research' ? (
                  <PaperBindingFields id={mission.id} binding={mission.overleaf} config={paper} change={setPaper} verify={verification.verify}
                    live={liveMode} machines={machines} disabled={saving || status==='paused'}/>
                ) : mission.overleaf?.state === 'ready' && (
                  <p className="paper-paused">{tr('切回通用将暂停同步，保留草稿和历史')}</p>
                )}
                {template==='research' && status==='paused' &&
                  <p className="paper-paused">{tr('恢复运行后可修改论文绑定')}</p>}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[12.5px] font-medium text-secondary mb-1.5">
                      {tr('Mission 名称')}
                    </label>
                    <input
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-3 text-[13.5px] text-primary focus:border-strong focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[12.5px] font-medium text-secondary mb-1.5">
                      {tr('运行状态')}
                    </label>
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value as 'active' | 'paused')}
                      className="h-9 w-full rounded-lg border border-hairline bg-canvas/50 px-2.5 text-[13px] text-primary"
                    >
                      <option value="active">{tr('active (运行中)')}</option>
                      <option value="paused">{tr('paused (已暂停)')}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[12.5px] font-medium text-secondary mb-1.5">
                    {tr('背景说明 (Background)')}
                  </label>
                  <textarea
                    rows={4}
                    value={background}
                    onChange={(e) => setBackground(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-canvas/50 p-3 text-[13px] text-primary focus:border-strong focus:outline-none"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[12.5px] font-medium text-secondary">
                      {tr('共享参考资料 (Knowledge)')}
                    </label>
                    <button
                      type="button"
                      onClick={() => setKnowledge((prev) => [...prev, { name: '', location: '' }])}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{tr('添加条目')}</span>
                    </button>
                  </div>
                  <div className="space-y-2">
                    {knowledge.map((k, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          value={k.name}
                          onChange={(e) =>
                            setKnowledge((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, name: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder={tr('名称（如 审稿意见）')}
                          className="h-8 w-1/3 rounded-lg border border-hairline bg-canvas/50 px-2.5 text-[12.5px] text-primary"
                        />
                        <input
                          value={k.location}
                          onChange={(e) =>
                            setKnowledge((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, location: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder={tr('路径或 URL（如 shared/reviews/）')}
                          className="h-8 flex-1 rounded-lg border border-hairline bg-canvas/50 px-2.5 font-mono-code text-[12px] text-primary"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setKnowledge((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-rose-500/12 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 pt-1 text-[12.5px] text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyNodes}
                    onChange={(e) => setNotifyNodes(e.target.checked)}
                    className="rounded border-hairline"
                  />
                  <span>{tr('保存后通知已开展对话的节点刷新 muho context（跳过空白会话）')}</span>
                </label>
              </>
            ) : (
              <>
                {/* Scheduler block */}
                <div className="rounded-xl border border-hairline bg-canvas/40 p-4 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13.5px] font-semibold text-primary">
                        {tr('看板自动调度 (scheduler)')}
                      </div>
                      <div className="text-[12px] text-muted">
                        {tr('只派发经独立审核、用户授权且依赖已完成的 Todo 卡片')}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={schedulerEnabled}
                      onChange={(e) => setSchedulerEnabled(e.target.checked)}
                      className="h-4 w-4 cursor-pointer"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[12px] text-muted mb-1">dispatcher_node</label>
                      <input
                        value={dispatcherNode}
                        onChange={(e) => setDispatcherNode(e.target.value)}
                        className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[12.5px] text-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-muted mb-1">
                        {tr('并发上限（不含 dispatcher）')}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={64}
                        value={maxConcurrent}
                        onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                        className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-muted mb-1">
                        {tr('验收最大返工轮次')}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        value={maxRework}
                        onChange={(e) => setMaxRework(Number(e.target.value))}
                        className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary"
                      />
                    </div>
                  </div>

                  {schedulerEnabled && (
                    <div className="rounded-lg border border-hairline bg-surface p-3 text-[12px] space-y-2.5">
                      {existingDispatcher ? (
                        <div className="flex items-center gap-2 text-secondary">
                          <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                          <span>
                            {tr('调度节点')}{' '}
                            <code className="font-mono-code text-primary">{targetDispatcherId}</code>{' '}
                            {tr('已存在（')}{existingDispatcher.agent?.client ?? 'agent'}
                            {existingDispatcher.agent?.config?.model
                              ? ` / ${existingDispatcher.agent.config.model}`
                              : ''}
                            {existingDispatcher.agent?.config?.effort
                              ? ` · ${existingDispatcher.agent.config.effort}`
                              : ''}
                            {' · '}
                            {existingDispatcher.status}）
                          </span>
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-secondary">
                              {tr('保存后将自动创建并启动常驻调度节点')}{' '}
                              <code className="font-mono-code text-primary">
                                {targetDispatcherId}
                              </code>
                            </span>
                            {catalogModels.length > 0 && (
                              <select
                                defaultValue=""
                                onChange={(e) => {
                                  const picked = catalogModels.find((m) => m.id === e.target.value);
                                  if (!picked) return;
                                  setDispatcherClient(picked.client);
                                  setDispatcherModel(picked.model_name);
                                  setDispatcherEffort(picked.effort ?? '');
                                  e.target.value = '';
                                }}
                                className="h-7 rounded-md border border-hairline bg-canvas px-2 text-[11.5px] text-secondary"
                              >
                                <option value="">{tr('快速套用模型档位…')}</option>
                                {catalogModels.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.id} ({m.client}/{m.model_name}
                                    {m.effort ? ` · ${m.effort}` : ''})
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[11px] text-muted mb-1">Harness</label>
                              <select
                                value={dispatcherClient}
                                onChange={(e) => {
                                  const next = e.target.value as HarnessClient;
                                  if (next !== dispatcherClient) {
                                    setDispatcherClient(next);
                                    setDispatcherModel('');
                                    setDispatcherEffort('');
                                  }
                                }}
                                className="h-8 w-full rounded-md border border-hairline bg-canvas px-2 text-[12px] text-primary"
                              >
                                {HARNESS_CLIENTS.map((id) => (
                                  <option key={id} value={id}>
                                    {HARNESS_UI_META[id].shortLabel}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <ModelEffortFields
                              client={dispatcherClient}
                              model={dispatcherModel}
                              effort={dispatcherEffort}
                              liveMode={liveMode}
                              allowEmptyModel
                              modelLabel={tr('模型')}
                              effortLabel="Effort"
                              size="sm"
                              onChangeModel={setDispatcherModel}
                              onChangeEffort={setDispatcherEffort}
                            />
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Independent Recovery block */}
                <div className="rounded-xl border border-hairline bg-canvas/40 p-4 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13.5px] font-semibold text-primary">
                        {tr('断网与休眠自愈 (recovery)')}
                      </div>
                      <div className="text-[12px] text-muted">
                        {tr('独立于自动调度生效：网络恢复或电脑休眠唤醒后，自动向中断节点发送续跑指令')}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={recoveryAutoResume}
                      onChange={(e) => setRecoveryAutoResume(e.target.checked)}
                      className="h-4 w-4 cursor-pointer"
                    />
                  </div>

                  <div className="max-w-xs">
                    <label className="block text-[12px] text-muted mb-1">
                      {tr('单节点最大自动续跑次数（超限升级 Inbox）')}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={recoveryMaxAttempts}
                      onChange={(e) => setRecoveryMaxAttempts(Number(e.target.value))}
                      className="h-9 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[13px] text-primary"
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          {saveError && <div role="alert" className="px-5 py-2 text-[12px] text-rose-500 break-words">{saveError}</div>}
          <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg border border-hairline px-4 text-[13px] text-secondary hover:bg-elevated cursor-pointer"
            >
              {tr('取消')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-accent px-4 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {saving ? tr('保存中…') : tr('保存更改')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
