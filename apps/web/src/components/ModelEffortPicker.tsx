import { tr, getLocale } from '../i18n';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Plus, RefreshCw, X } from 'lucide-react';
import { HARNESS_UI_META } from '../config/harnesses';
import { HarnessClient, HarnessModelDiscoveryResult } from '../types/muho';
import { daemonApi } from '../api/daemonClient';
import { Select, SelectOption } from './Select';
import { SelectableChipGroup, SelectableChipOption } from './SettingsControls';

const FALLBACK_EFFORTS: Record<HarnessClient, string[]> = Object.fromEntries(
  (Object.keys(HARNESS_UI_META) as HarnessClient[]).map((id) => [
    id,
    [...HARNESS_UI_META[id].fallbackEfforts],
  ]),
) as Record<HarnessClient, string[]>;

const clientDiscoveryCache = new Map<HarnessClient, HarnessModelDiscoveryResult>();

export function useHarnessModelDiscovery(client: HarnessClient, liveMode = true) {
  const [data, setData] = useState<HarnessModelDiscoveryResult | null>(
    () => clientDiscoveryCache.get(client) ?? null,
  );
  const [loading, setLoading] = useState(false);

  const probe = useCallback(
    async (refresh = false) => {
      if (!liveMode) {
        setData(null);
        return;
      }
      if (!refresh && clientDiscoveryCache.has(client)) {
        setData(clientDiscoveryCache.get(client) ?? null);
        return;
      }
      setLoading(true);
      try {
        const res = await daemonApi.discoverHarnessModels(client, refresh);
        clientDiscoveryCache.set(client, res);
        setData(res);
      } catch {
        setData(clientDiscoveryCache.get(client) ?? null);
      } finally {
        setLoading(false);
      }
    },
    [client, liveMode],
  );

  useEffect(() => {
    void probe(false);
  }, [probe]);

  return { data, loading, refresh: () => void probe(true) };
}

interface ModelEffortFieldsProps {
  client: HarnessClient;
  model: string;
  effort: string;
  liveMode?: boolean;
  allowEmptyModel?: boolean;
  modelLabel?: string;
  effortLabel?: string;
  size?: 'sm' | 'md';
  layout?: 'dropdown' | 'inline';
  onChangeModel: (model: string) => void;
  onChangeEffort: (effort: string) => void;
}

export const ModelEffortFields: React.FC<ModelEffortFieldsProps> = ({
  client,
  model,
  effort,
  liveMode = true,
  allowEmptyModel = true,
  modelLabel = tr('模型'),
  effortLabel = 'Effort',
  size = 'md',
  layout = 'dropdown',
  onChangeModel,
  onChangeEffort,
}) => {
  const { data: discovery, loading, refresh } = useHarnessModelDiscovery(client, liveMode);
  const [customModelDraft, setCustomModelDraft] = useState('');
  const [showCustomEffort, setShowCustomEffort] = useState(false);
  const [customEffortDraft, setCustomEffortDraft] = useState('');

  useEffect(() => {
    setCustomModelDraft('');
    setShowCustomEffort(false);
    setCustomEffortDraft('');
  }, [client]);

  const selectedEntry = useMemo(
    () => (discovery?.models ?? []).find((m) => m.id === model.trim()),
    [discovery, model],
  );

  const modelOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [];
    const seen = new Set<string>();
    if (allowEmptyModel) {
      opts.push({
        value: '',
        label: discovery?.defaultModel ? tr('原生默认 ({0})', discovery.defaultModel) : tr('原生默认模型'),
        meta: tr('默认'),
      });
      seen.add('');
    }
    for (const m of discovery?.models ?? []) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      opts.push({
        value: m.id,
        label: m.id,
        dotClass: 'bg-emerald-500',
        meta: m.label,
      });
    }
    if (model.trim() && !seen.has(model.trim())) {
      opts.push({
        value: model.trim(),
        label: model.trim(),
        dotClass: 'bg-zinc-400',
        meta: tr('自定义'),
      });
    }
    return opts;
  }, [getLocale(), discovery, allowEmptyModel, model]);

  const effortEmbedded = Boolean(selectedEntry?.effortEmbedded);

  const availableEfforts = useMemo<string[]>(() => {
    if (effortEmbedded) return [];
    if (selectedEntry) {
      return selectedEntry.supportedEfforts;
    }
    return discovery?.defaultEfforts ?? FALLBACK_EFFORTS[client] ?? [];
  }, [effortEmbedded, selectedEntry, discovery, client]);

  const effortOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [
      {
        value: '',
        label:
          selectedEntry?.defaultEffort
            ? tr('默认 ({0})', selectedEntry.defaultEffort)
            : tr('默认 / 不指定'),
      },
    ];
    const seen = new Set<string>(['']);
    for (const lv of availableEfforts) {
      if (seen.has(lv)) continue;
      seen.add(lv);
      opts.push({
        value: lv,
        label: lv,
        meta: selectedEntry?.defaultEffort === lv ? tr('默认') : undefined,
      });
    }
    if (effort.trim() && !seen.has(effort.trim())) {
      opts.push({
        value: effort.trim(),
        label: effort.trim(),
        meta: tr('自定义'),
      });
    }
    return opts;
  }, [getLocale(), availableEfforts, selectedEntry, effort]);

  const handleSelectModel = (nextModel: string) => {
    onChangeModel(nextModel);
    const entry = (discovery?.models ?? []).find((m) => m.id === nextModel.trim());
    if (!entry) return;
    if (entry.effortEmbedded) {
      if (effort) onChangeEffort('');
      return;
    }
    if (entry.supportedEfforts.length === 0) {
      if (effort) onChangeEffort('');
      return;
    }
    if (effort && !entry.supportedEfforts.includes(effort)) {
      onChangeEffort(entry.defaultEffort ?? '');
    }
  };

  if (layout === 'inline') {
    const discoveredCount = discovery?.models?.length ?? 0;
    const inlineModelChoices: SelectableChipOption<string>[] = modelOptions.map((opt) => ({
      value: opt.value,
      label: opt.label,
      sublabel: opt.meta,
      dotClass: opt.dotClass,
      title: opt.meta ? `${opt.label} · ${opt.meta}` : opt.label,
    }));
    const inlineEffortChoices: SelectableChipOption<string>[] = effortOptions.map((opt) => ({
      value: opt.value,
      label: opt.label,
      sublabel: opt.meta,
      title: opt.label,
    }));

    const applyCustomModel = () => {
      const trimmed = customModelDraft.trim();
      if (!trimmed) return;
      handleSelectModel(trimmed);
      setCustomModelDraft('');
    };

    const applyCustomEffort = () => {
      const trimmed = customEffortDraft.trim();
      if (!trimmed) return;
      onChangeEffort(trimmed);
      setCustomEffortDraft('');
      setShowCustomEffort(false);
    };

    return (
      <div className="space-y-4">
        {/* Inline Model Picker */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-[12.5px] font-medium text-secondary">{modelLabel}</span>
              {discoveredCount > 0 && (
                <span className="rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[10.5px] text-muted">
                  {discoveredCount}
                </span>
              )}
              {model.trim() ? (
                <span className="rounded-md border border-accent/40 bg-accent-soft px-2 py-0.5 font-mono-code text-[11px] font-medium text-primary truncate max-w-[260px]">
                  {model.trim()}
                </span>
              ) : allowEmptyModel ? (
                <span className="text-[11.5px] text-muted">
                  {discovery?.defaultModel
                    ? tr('原生默认 ({0})', discovery.defaultModel)
                    : tr('原生默认模型')}
                </span>
              ) : null}
            </div>
            {liveMode && (
              <button
                type="button"
                onClick={refresh}
                title={
                  discovery?.source
                    ? tr('重新探测本机模型（来源：{0}）', discovery.source)
                    : tr('重新探测本机模型')
                }
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                <span>{loading ? tr('探测中…') : tr('刷新')}</span>
              </button>
            )}
          </div>

          {discoveredCount > 0 ? (
            <div className="space-y-2">
              <SelectableChipGroup
                value={model}
                options={inlineModelChoices}
                onChange={handleSelectModel}
                ariaLabel={modelLabel}
                mono
                size="sm"
                layout="grid"
                searchThreshold={6}
                searchPlaceholder={tr('搜索模型…')}
                maxScrollHeightClass="max-h-48"
              />
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={customModelDraft}
                  onChange={(e) => setCustomModelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      applyCustomModel();
                    }
                  }}
                  placeholder={tr('输入自定义模型名…')}
                  className="h-8.5 min-w-0 flex-1 rounded-lg border border-hairline bg-canvas/60 px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!customModelDraft.trim()}
                  onClick={applyCustomModel}
                  className="inline-flex h-8.5 shrink-0 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] font-medium text-primary hover:bg-elevated disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{tr('使用自定义')}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {allowEmptyModel && (
                <button
                  type="button"
                  aria-pressed={!model.trim()}
                  onClick={() => handleSelectModel('')}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-[12px] transition-all cursor-pointer shrink-0 ${
                    !model.trim()
                      ? 'border-accent bg-accent-soft text-primary font-medium'
                      : 'border-hairline bg-surface text-secondary hover:border-strong hover:text-primary'
                  }`}
                >
                  {!model.trim() && <Check className="h-3.5 w-3.5 text-accent" />}
                  <span>{tr('原生默认模型')}</span>
                </button>
              )}
              <input
                type="text"
                required={!allowEmptyModel}
                aria-label={modelLabel}
                value={model}
                onChange={(e) => handleSelectModel(e.target.value)}
                placeholder={
                  loading
                    ? tr('探测中…')
                    : allowEmptyModel
                      ? tr('输入自定义模型名…')
                      : tr('选择或输入模型名')
                }
                className="h-9 min-w-[180px] flex-1 rounded-lg border border-hairline bg-canvas/60 px-3 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Inline Effort Picker */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-medium text-secondary">{effortLabel}</div>
          {effortEmbedded ? (
            <div
              title={tr('该模型名已包含推理档位后缀，无需重复传递 --effort')}
              className="inline-flex h-8.5 items-center rounded-lg border border-hairline bg-rail px-3 text-[12px] text-muted"
            >
              {tr('已内置在模型名中')}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <SelectableChipGroup
                  value={effort}
                  options={inlineEffortChoices}
                  onChange={onChangeEffort}
                  ariaLabel={effortLabel}
                  mono
                  size="sm"
                  searchThreshold={20}
                />
                {!showCustomEffort && (
                  <button
                    type="button"
                    onClick={() => setShowCustomEffort(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-dashed border-hairline px-2.5 py-1.5 text-[11.5px] text-muted hover:border-strong hover:text-primary transition-colors cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{tr('自定义')}</span>
                  </button>
                )}
              </div>

              {showCustomEffort && (
                <div className="flex max-w-xs items-center gap-1.5">
                  <input
                    type="text"
                    value={customEffortDraft}
                    onChange={(e) => setCustomEffortDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        applyCustomEffort();
                      } else if (e.key === 'Escape') {
                        e.stopPropagation();
                        setShowCustomEffort(false);
                      }
                    }}
                    placeholder={tr('自定义 effort…')}
                    className="h-8 min-w-0 flex-1 rounded-lg border border-hairline bg-canvas/60 px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!customEffortDraft.trim()}
                    onClick={applyCustomEffort}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent hover:opacity-90 disabled:opacity-40 cursor-pointer"
                    title={tr('使用自定义')}
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCustomEffort(false);
                      setCustomEffortDraft('');
                    }}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline text-muted hover:bg-elevated hover:text-primary cursor-pointer"
                    title={tr('取消')}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const labelCls = size === 'sm' ? 'text-[11px] text-muted' : 'text-[12px] text-muted';
  const selectHeight = size === 'sm' ? 'h-8' : 'h-9';

  return (
    <>
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-1 mb-1">
          <label className={`block truncate ${labelCls}`}>
            {modelLabel}
            {discovery && (discovery.models?.length ?? 0) > 0 && (
              <span className="ml-1 font-mono-code text-[10px] opacity-75">
                ({discovery.models.length})
              </span>
            )}
          </label>
          {liveMode && (
            <button
              type="button"
              onClick={refresh}
              title={
                discovery?.source
                  ? tr('重新探测本机模型（来源：{0}）', discovery.source)
                  : tr('重新探测本机模型')
              }
              className="inline-flex items-center gap-0.5 text-[10.5px] text-muted hover:text-primary cursor-pointer shrink-0"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
        <Select
          size={size}
          mono
          value={model}
          options={modelOptions}
          onChange={handleSelectModel}
          placeholder={loading ? tr('探测中…') : allowEmptyModel ? tr('原生默认模型') : tr('选择或输入模型名')}
          allowCustom
          customPlaceholder={tr('输入自定义模型名…')}
          minMenuWidth={280}
          className={`w-full ${selectHeight}`}
        />
      </div>

      <div className="min-w-0">
        <label className={`block truncate mb-1 ${labelCls}`}>{effortLabel}</label>
        {effortEmbedded ? (
          <div
            title={tr('该模型名已包含推理档位后缀，无需重复传递 --effort')}
            className={`${selectHeight} flex w-full items-center rounded-lg border border-hairline bg-rail px-2.5 text-[12px] text-muted truncate`}
          >
            {tr('已内置在模型名中')}
          </div>
        ) : (
          <Select
            size={size}
            mono
            value={effort}
            options={effortOptions}
            onChange={onChangeEffort}
            placeholder={tr('默认 / 不指定')}
            allowCustom
            customPlaceholder={tr('自定义 effort…')}
            minMenuWidth={160}
            className={`w-full ${selectHeight}`}
          />
        )}
      </div>
    </>
  );
};
