import { tr } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { KnowledgeLink, Mission, MissionTemplate, type OverleafConfig } from '../types/muho';
import { type DaemonMachineInfo } from '../api/daemonClient';
import { normalizePaper, PaperBindingFields, usePaperVerification } from './overleaf/PaperBindingFields';
import { isValidMissionId, suggestMissionId } from '../utils/missionId';
import {
  buildMissionTemplateArtSrc,
  isMissionTemplateArtReady,
  markMissionTemplateArtReady,
  MISSION_TEMPLATE_ART_HEIGHT,
  MISSION_TEMPLATE_ART_RETRY_DELAYS_MS,
  MISSION_TEMPLATE_ART_WIDTH,
  resetMissionTemplateArtReady,
} from '../utils/missionTemplateArt';
import { nowTimeStr } from '../utils/missionYaml';

interface CreateMissionWizardProps {
  existingMissionIds: string[];
  onClose: () => void;
  onCreate: (mission: Mission, overleaf?: OverleafConfig) => Promise<void> | void;
  liveMode?: boolean;
  machines?: DaemonMachineInfo[];
  onOpenOperator?: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled):not([type="radio"]), input[type="radio"]:checked:not(:disabled), textarea:not(:disabled), select:not(:disabled), [href]';

export const CreateMissionWizard: React.FC<CreateMissionWizardProps> = ({
  existingMissionIds,
  onClose,
  onCreate,
  onOpenOperator,
  liveMode = false,
  machines,
}) => {
  const [paper, setPaper] = useState<OverleafConfig | null>(null);
  const verification = usePaperVerification();
  const [template, setTemplate] = useState<MissionTemplate>('general');
  const [missionName, setMissionName] = useState('');
  const [customId, setCustomId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [background, setBackground] = useState('');
  const [knowledge, setKnowledge] = useState<KnowledgeLink[]>([]);
  const [newKnowName, setNewKnowName] = useState('');
  const [newKnowLoc, setNewKnowLoc] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [artAttempt, setArtAttempt] = useState(0);
  const [artLoaded, setArtLoaded] = useState<Record<MissionTemplate, boolean>>(() => {
    const ready = isMissionTemplateArtReady();
    return { general: ready, research: ready };
  });
  const [artExhausted, setArtExhausted] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const idInputRef = useRef<HTMLInputElement | null>(null);
  const artImgRefs = useRef<Record<MissionTemplate, HTMLImageElement | null>>({
    general: null,
    research: null,
  });
  const artRetryTimerRef = useRef<number | null>(null);
  const scheduledRetryForAttemptRef = useRef<number>(-1);

  const artSrc = useMemo(() => buildMissionTemplateArtSrc(artAttempt), [artAttempt]);

  const clearArtRetryTimer = useCallback(() => {
    if (artRetryTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(artRetryTimerRef.current);
      artRetryTimerRef.current = null;
    }
  }, []);

  const scheduleArtRetry = useCallback(
    (failedAttempt: number) => {
      if (typeof window === 'undefined') return;
      if (scheduledRetryForAttemptRef.current === failedAttempt) return;
      const delay = MISSION_TEMPLATE_ART_RETRY_DELAYS_MS[failedAttempt];
      if (delay === undefined) {
        setArtExhausted(true);
        return;
      }
      scheduledRetryForAttemptRef.current = failedAttempt;
      clearArtRetryTimer();
      artRetryTimerRef.current = window.setTimeout(() => {
        artRetryTimerRef.current = null;
        setArtAttempt((prev) => (prev === failedAttempt ? failedAttempt + 1 : prev));
      }, delay);
    },
    [clearArtRetryTimer],
  );

  const triggerManualArtRecovery = useCallback(() => {
    clearArtRetryTimer();
    scheduledRetryForAttemptRef.current = -1;
    setArtExhausted(false);
    setArtAttempt((prev) => prev + 1);
  }, [clearArtRetryTimer]);

  const markCardArtLoaded = useCallback(
    (id: MissionTemplate, loadedUrl: string) => {
      clearArtRetryTimer();
      markMissionTemplateArtReady(loadedUrl);
      setArtExhausted(false);
      setArtLoaded((prev) => {
        const otherId: MissionTemplate = id === 'general' ? 'research' : 'general';
        const otherImg = artImgRefs.current[otherId];
        const otherReady = Boolean(otherImg && otherImg.complete && otherImg.naturalWidth > 0);
        if (prev[id] && (!otherReady || prev[otherId])) return prev;
        return {
          ...prev,
          [id]: true,
          ...(otherReady ? { [otherId]: true } : {}),
        };
      });
    },
    [clearArtRetryTimer],
  );

  useEffect(() => () => clearArtRetryTimer(), [clearArtRetryTimer]);

  useEffect(() => {
    const entries: Array<[MissionTemplate, HTMLImageElement | null]> = [
      ['general', artImgRefs.current.general],
      ['research', artImgRefs.current.research],
    ];
    let sawFailure = false;
    for (const [id, img] of entries) {
      if (!img || !img.complete) continue;
      if (img.naturalWidth > 0) {
        markCardArtLoaded(id, img.getAttribute('src') || artSrc);
      } else if (artAttempt === 0) {
        sawFailure = true;
      }
    }
    if (sawFailure) {
      resetMissionTemplateArtReady();
      scheduleArtRetry(artAttempt);
    }
  }, [artAttempt, artSrc, markCardArtLoaded, scheduleArtRetry]);

  useEffect(() => {
    if (!artExhausted || typeof window === 'undefined') return;
    const onRecover = () => {
      if (document.visibilityState === 'hidden') return;
      triggerManualArtRecovery();
    };
    window.addEventListener('online', onRecover);
    window.addEventListener('focus', onRecover);
    document.addEventListener('visibilitychange', onRecover);
    return () => {
      window.removeEventListener('online', onRecover);
      window.removeEventListener('focus', onRecover);
      document.removeEventListener('visibilitychange', onRecover);
    };
  }, [artExhausted, triggerManualArtRecovery]);

  const suggestedId = useMemo(
    () => suggestMissionId(missionName, existingMissionIds, template),
    [missionName, existingMissionIds, template],
  );

  const effectiveId = (idTouched ? customId : suggestedId).trim();
  const idFormatInvalid = Boolean(effectiveId) && !isValidMissionId(effectiveId);
  const idDuplicate = Boolean(effectiveId) && existingMissionIds.includes(effectiveId);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof window !== 'undefined' && window.innerWidth > 700) {
      nameInputRef.current?.focus();
    } else {
      dialogRef.current?.focus();
    }
    return () => {
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    if (!error) return;
    dialogRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const addKnowledge = () => {
    if (!newKnowName.trim() || !newKnowLoc.trim()) return;
    setKnowledge((prev) => [...prev, { name: newKnowName.trim(), location: newKnowLoc.trim() }]);
    setNewKnowName('');
    setNewKnowLoc('');
  };

  const submitForm = async () => {
    if (submitting) return;
    const trimmedName = missionName.trim();
    const resolvedId = effectiveId;

    if (!trimmedName && !resolvedId) {
      setError(tr('请填写 Mission 名称'));
      nameInputRef.current?.focus();
      return;
    }

    if (!resolvedId || !isValidMissionId(resolvedId)) {
      setShowDetails(true);
      setError(tr('Mission ID 仅支持字母、数字、下划线和连字符'));
      requestAnimationFrame(() => idInputRef.current?.focus());
      return;
    }

    if (existingMissionIds.includes(resolvedId)) {
      setShowDetails(true);
      setError(tr('ID「{0}」已存在', resolvedId));
      requestAnimationFrame(() => idInputRef.current?.focus());
      return;
    }

    const finalKnowledge = [...knowledge];
    if (newKnowName.trim() && newKnowLoc.trim()) {
      finalKnowledge.push({ name: newKnowName.trim(), location: newKnowLoc.trim() });
    }

    const displayName = trimmedName || resolvedId;
    const t = nowTimeStr();
    const today = new Date().toISOString().slice(0, 10);
    const newMission: Mission = {
      id: resolvedId,
      name: displayName,
      template,
      background: background.trim() || tr('{0} 协同任务', displayName),
      agentsMd: `## Mission 专属规则\n1. 所有公共状态与任务进展及时回填至 \`shared/kanban/\`。\n2. 遇阻超出权限时向父节点汇报，或执行 \`muho ask-human\` 推送至 Priority Inbox。`,
      knowledge: finalKnowledge,
      nodes: [],
      kanbanFields: [],
      kanbanCards: [],
      auditEvents: [],
      inboxItems: [],
      createdAt: `${today} ${t.slice(0, 5)}`,
    };

    setError('');
    setSubmitting(true);
    try {
      const config = template === 'research' && paper ? normalizePaper(paper, resolvedId) : undefined;
      if (config) await verification.beforeSubmit(config);
      await onCreate(newMission, config);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already exists|archived|invalid mission id/i.test(msg)) {
        setShowDetails(true);
      }
      setError(msg || tr('创建 Mission 失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitForm();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!submitting) onClose();
      return;
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitForm();
      return;
    }
    if (e.key === 'Tab') {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const fields = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.tabIndex !== -1,
      );
      const first = fields[0];
      const last = fields[fields.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const templates: Array<{ id: MissionTemplate; label: string; detail: string }> = [
    {
      id: 'general',
      label: tr('通用'),
      detail: tr('日常任务与多智能体协作'),
    },
    {
      id: 'research',
      label: tr('科研'),
      detail: tr('实验协作与论文写作'),
    },
  ];

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      onKeyDown={handleKeyDown}
      className="muho-launch-overlay"
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={tr('新建 Mission')}
        className="muho-launch-dialog"
      >
        <div className="muho-launch-heading">
          <h2>{tr('新建 Mission')}</h2>
          <button
            type="button"
            aria-label={tr('关闭')}
            title={tr('关闭')}
            disabled={submitting}
            onClick={onClose}
            className="muho-launch-close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="muho-launch-form" noValidate>
          <div className="muho-launch-body" inert={submitting}>
            <fieldset className="muho-launch-templates">
              <legend>{tr('Mission 模板')}</legend>
              {templates.map((item) => {
                const selected = template === item.id;
                return (
                  <label key={item.id} className="muho-launch-card">
                    <input
                      type="radio"
                      name="mission-template"
                      value={item.id}
                      aria-label={item.label}
                      checked={selected}
                      onChange={() => {
                        setTemplate(item.id);
                        setError('');
                        if (artExhausted && (!artLoaded.general || !artLoaded.research)) {
                          triggerManualArtRecovery();
                        }
                      }}
                    />
                    <div
                      className={`muho-launch-art ${item.id}${artLoaded[item.id] ? ' is-loaded' : ''}`}
                      aria-hidden="true"
                    >
                      <img
                        key={`${item.id}-${artAttempt}`}
                        ref={(el) => {
                          artImgRefs.current[item.id] = el;
                        }}
                        src={artSrc}
                        alt=""
                        width={MISSION_TEMPLATE_ART_WIDTH}
                        height={MISSION_TEMPLATE_ART_HEIGHT}
                        decoding="sync"
                        fetchPriority="high"
                        draggable={false}
                        onLoad={(e) => {
                          if (e.currentTarget.naturalWidth > 0) {
                            markCardArtLoaded(item.id, e.currentTarget.getAttribute('src') || artSrc);
                          }
                        }}
                        onError={() => {
                          resetMissionTemplateArtReady();
                          setArtLoaded((prev) => (!prev[item.id] ? prev : { ...prev, [item.id]: false }));
                          scheduleArtRetry(artAttempt);
                        }}
                      />
                    </div>
                    <div className="muho-launch-card-head">
                      <b>{item.label}</b>
                      <span className="muho-launch-choice" aria-hidden="true">
                        {selected && <Check />}
                      </span>
                    </div>
                    <span className="muho-launch-detail">{item.detail}</span>
                  </label>
                );
              })}
            </fieldset>

            <label className="muho-launch-field">
              {tr('Mission 名称')}
              <input
                ref={nameInputRef}
                name="mission-name"
                value={missionName}
                autoComplete="off"
                placeholder={
                  template === 'research' ? tr('例如，ICSE 论文修订') : tr('例如，下一版发布计划')
                }
                onChange={(e) => {
                  setMissionName(e.target.value);
                  setError('');
                }}
                className="muho-launch-input"
              />
            </label>

            {template === 'research' && (
              <PaperBindingFields id={effectiveId} config={paper} change={setPaper} verify={verification.verify}
                live={liveMode} machines={machines} disabled={submitting}/>
            )}
            <button
              type="button"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((prev) => !prev)}
              className="muho-launch-disclosure"
            >
              <Settings2 className="h-3.5 w-3.5 shrink-0 opacity-75" />
              <span>{tr('Mission ID 与更多设置')}</span>
              <span className="muho-launch-disclosure-spacer" />
              {effectiveId && (
                <span className="muho-launch-id-pill font-mono-code">{effectiveId}</span>
              )}
              {showDetails ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
              )}
            </button>

            {showDetails && (
              <div className="muho-launch-details">
                <label className="muho-launch-field">
                  Mission ID
                  <input
                    ref={idInputRef}
                    name="mission-id"
                    value={idTouched ? customId : suggestedId}
                    autoComplete="off"
                    placeholder={tr('例如：acl-rebuttal')}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (next.trim() === '') {
                        setIdTouched(false);
                        setCustomId('');
                      } else {
                        setIdTouched(true);
                        setCustomId(next);
                      }
                      setError('');
                    }}
                    className={`muho-launch-input font-mono-code ${
                      idDuplicate || idFormatInvalid ? 'invalid' : ''
                    }`}
                  />
                  <div className="muho-launch-hint">
                    {idDuplicate
                      ? tr('ID「{0}」已存在', effectiveId)
                      : idFormatInvalid
                        ? tr('Mission ID 仅支持字母、数字、下划线和连字符')
                        : tr('已根据名称自动建议唯一 ID，可自由修改；创建后不可变更')}
                  </div>
                </label>

                <label className="muho-launch-field">
                  {tr('任务背景')}
                  <textarea
                    name="mission-background"
                    rows={2}
                    value={background}
                    onChange={(e) => setBackground(e.target.value)}
                    placeholder={tr('可选，简述目标与分工，将共享给所有节点')}
                    className="muho-launch-textarea"
                  />
                </label>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="muho-launch-field">
                      {tr('参考资料')}
                      {knowledge.length > 0 ? ` (${knowledge.length})` : tr('（可选）')}
                    </span>
                  </div>

                  {knowledge.length > 0 && (
                    <div className="space-y-1.5 mb-2">
                      {knowledge.map((k, idx) => (
                        <div
                          key={`${k.name}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-hairline px-2.5 py-1.5 text-[12px]"
                          style={{ background: 'var(--launch-input-bg)' }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-medium shrink-0">{k.name}</span>
                            <span className="truncate font-mono-code text-[11.5px] opacity-70">
                              {k.location}
                            </span>
                          </div>
                          <button
                            type="button"
                            aria-label={tr('移除')}
                            onClick={() => setKnowledge((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      value={newKnowName}
                      onChange={(e) => setNewKnowName(e.target.value)}
                      placeholder={tr('名称')}
                      className="muho-launch-input muho-launch-input-compact flex-1"
                    />
                    <input
                      value={newKnowLoc}
                      onChange={(e) => setNewKnowLoc(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          addKnowledge();
                        }
                      }}
                      placeholder={tr('路径或 URL')}
                      className="muho-launch-input muho-launch-input-compact font-mono-code flex-1"
                    />
                    <button
                      type="button"
                      onClick={addKnowledge}
                      disabled={!newKnowName.trim() || !newKnowLoc.trim()}
                      className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-lg border px-3 text-[12px] font-medium disabled:opacity-40 cursor-pointer"
                      style={{
                        borderColor: 'var(--launch-input-border)',
                        background: 'var(--launch-input-bg)',
                        color: 'var(--launch-ink)',
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {tr('添加')}
                    </button>
                  </div>
                  <div className="muho-launch-hint">
                    {tr('知识库中的链接仅作参考，不会自动绑定外部项目')}
                  </div>
                </div>
              </div>
            )}

            {error && (
              <p role="alert" className="muho-launch-alert">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </p>
            )}
          </div>

          <div className="muho-launch-actions">
            {onOpenOperator ? (
              <button
                type="button"
                disabled={submitting}
                title={tr('或直接去 Muho Bot 让 Agent 帮你创建')}
                onClick={() => {
                  onClose();
                  onOpenOperator();
                }}
                className="muho-launch-bot-link"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className="muho-launch-bot-long">{tr('由 Muho Bot 协助')}</span>
                <span className="muho-launch-bot-short">Muho Bot</span>
              </button>
            ) : (
              <span />
            )}

            <div className="muho-launch-action-group">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="muho-launch-cancel"
              >
                {tr('取消')}
              </button>
              <button type="submit" disabled={submitting} className="muho-launch-primary">
                <span>{submitting ? tr('创建中…') : tr('创建 Mission')}</span>
                <ArrowRight className="h-4 w-4 shrink-0" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
