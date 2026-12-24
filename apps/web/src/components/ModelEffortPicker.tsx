import { tr, getLocale } from '../i18n';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { HarnessClient, HarnessModelDiscoveryResult } from '../types/muho';
import { daemonApi } from '../api/daemonClient';
import { Select, SelectOption } from './Select';

const FALLBACK_EFFORTS: Record<HarnessClient, string[]> = {
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  opencode: ['low', 'medium', 'high', 'xhigh', 'max'],
  kimi: ['low', 'high', 'max'],
};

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
  onChangeModel,
  onChangeEffort,
}) => {
  const { data: discovery, loading, refresh } = useHarnessModelDiscovery(client, liveMode);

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
