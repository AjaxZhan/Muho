import React, { useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../config/harnesses';
import { tr } from '../i18n';
import type { HarnessClient } from '../types/muho';
import { NodeAppIcon } from './NodeAppIcon';

export interface SettingsPageHeaderProps {
  title: React.ReactNode;
  badge?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}

export const SettingsPageHeader: React.FC<SettingsPageHeaderProps> = ({
  title,
  badge,
  description,
  actions,
}) => (
  <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="text-[20px] font-semibold tracking-tight text-primary leading-snug">
          {title}
        </h1>
        {badge}
      </div>
      {description && (
        <p className="mt-1 text-[13px] leading-relaxed text-secondary">{description}</p>
      )}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
  </header>
);

export interface SettingsCardProps {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  headerAction?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  noPadding?: boolean;
  highlighted?: boolean;
}

export const SettingsCard: React.FC<SettingsCardProps> = ({
  title,
  subtitle,
  icon,
  headerAction,
  footer,
  children,
  className = '',
  bodyClassName = '',
  noPadding = false,
  highlighted = false,
}) => (
  <section
    className={`rounded-2xl border bg-surface overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)] ${
      highlighted ? 'border-accent/60' : 'border-hairline'
    } ${className}`}
  >
    {(title || headerAction) && (
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-4 py-3.5 sm:px-5">
        <div className="flex items-start gap-2.5 min-w-0">
          {icon && (
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-elevated/80 text-secondary">
              {icon}
            </span>
          )}
          <div className="min-w-0">
            {title && (
              <h2 className="text-[14px] font-semibold text-primary leading-snug">{title}</h2>
            )}
            {subtitle && (
              <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{subtitle}</p>
            )}
          </div>
        </div>
        {headerAction && <div className="flex flex-wrap items-center gap-2 shrink-0">{headerAction}</div>}
      </div>
    )}
    <div className={noPadding ? bodyClassName : `p-4 sm:p-5 ${bodyClassName}`}>{children}</div>
    {footer && (
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-canvas/55 px-4 py-3 sm:px-5">
        {footer}
      </div>
    )}
  </section>
);

export interface SettingsRowProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  control: React.ReactNode;
  className?: string;
}

export const SettingsRow: React.FC<SettingsRowProps> = ({
  title,
  description,
  badge,
  control,
  className = '',
}) => (
  <div
    className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4 ${className}`}
  >
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-primary">{title}</span>
        {badge}
      </div>
      {description && (
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{description}</p>
      )}
    </div>
    <div className="shrink-0">{control}</div>
  </div>
);

function radioTabStop<T extends string>(
  options: readonly { value: T; disabled?: boolean }[],
  value: T,
) {
  return options.some(opt => opt.value === value && !opt.disabled)
    ? value
    : options.find(opt => !opt.disabled)?.value;
}

// Navigate the visible choices in DOM order, including filtered lists.
export function handleRadioArrowKey(event: React.KeyboardEvent<HTMLButtonElement>) {
  const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
  const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
  if (!forward && !backward && event.key !== 'Home' && event.key !== 'End') return;

  const group = event.currentTarget.closest('[role="radiogroup"]');
  if (!group) return;
  const choices = Array.from(group.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled'));
  if (!choices.length) return;
  event.preventDefault();
  let index = choices.indexOf(event.currentTarget);
  if (event.key === 'Home') index = 0;
  else if (event.key === 'End') index = choices.length - 1;
  else index = (index + (forward ? 1 : -1) + choices.length) % choices.length;
  const next = choices[index];
  if (next && next !== event.currentTarget) {
    next.focus();
    next.click();
  }
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string;
  lang?: string;
  title?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  fullWidth?: boolean;
  size?: 'sm' | 'md';
  wrap?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  fullWidth = false,
  size = 'md',
  wrap = false,
  className = '',
}: SegmentedControlProps<T>) {
  const tabStop = radioTabStop(options, value);
  const padCls = size === 'sm' ? 'px-2.5 py-1 text-[12px]' : 'px-3 py-1.5 text-[12.5px]';

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`${
        fullWidth ? 'flex w-full' : 'inline-flex max-w-full'
      } ${wrap ? 'flex-wrap' : 'overflow-x-auto no-scrollbar'} items-center gap-1 rounded-xl border border-hairline bg-rail p-1 ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const isDisabled = disabled || opt.disabled;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={opt.value === tabStop ? 0 : -1}
            lang={opt.lang}
            title={opt.title}
            disabled={isDisabled}
            onClick={() => {
              if (!isDisabled) onChange(opt.value);
            }}
            onKeyDown={handleRadioArrowKey}
            className={`${
              fullWidth ? 'flex-1 justify-center' : ''
            } inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--accent)] ${padCls} ${
              active
                ? 'border-hairline bg-surface text-primary font-medium shadow-xs'
                : 'border-transparent text-secondary hover:bg-elevated/60 hover:text-primary'
            }`}
          >
            {opt.icon && (
              <span className={`shrink-0 ${active ? 'text-primary' : 'text-muted'}`}>
                {opt.icon}
              </span>
            )}
            <span>{opt.label}</span>
            {opt.badge && (
              <span className="rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export interface OptionCardItem<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  badge?: string;
  badgeTone?: 'neutral' | 'success' | 'warning' | 'accent';
  disabled?: boolean;
}

export interface OptionCardGroupProps<T extends string> {
  value: T;
  options: readonly OptionCardItem<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  columns?: 2 | 3 | 4;
  disabled?: boolean;
  className?: string;
}

function toneBadgeClass(tone: OptionCardItem<string>['badgeTone']): string {
  switch (tone) {
    case 'success':
      return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'warning':
      return 'bg-amber-500/14 text-amber-700 dark:text-amber-300';
    case 'accent':
      return 'bg-accent-soft text-accent';
    default:
      return 'bg-elevated text-muted';
  }
}

export function OptionCardGroup<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  columns = 2,
  disabled = false,
  className = '',
}: OptionCardGroupProps<T>) {
  const tabStop = radioTabStop(options, value);
  const gridCls =
    columns === 4
      ? 'grid-cols-2 sm:grid-cols-4'
      : columns === 3
        ? 'grid-cols-1 sm:grid-cols-3'
        : 'grid-cols-1 sm:grid-cols-2';

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`grid gap-2.5 ${gridCls} ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const isDisabled = disabled || opt.disabled;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={opt.value === tabStop ? 0 : -1}
            disabled={isDisabled}
            onClick={() => {
              if (!isDisabled) onChange(opt.value);
            }}
            onKeyDown={handleRadioArrowKey}
            className={`group relative flex items-start gap-3 rounded-xl border p-3 text-left transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--accent)] ${
              active
                ? 'border-accent bg-accent-soft/75 ring-1 ring-[var(--accent-border)]'
                : 'border-hairline bg-canvas/55 hover:border-strong hover:bg-elevated/45'
            }`}
          >
            {opt.icon && (
              <span
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                  active
                    ? 'border-accent/40 bg-surface text-primary'
                    : 'border-hairline bg-surface text-secondary group-hover:text-primary'
                }`}
              >
                {opt.icon}
              </span>
            )}
            <div className="min-w-0 flex-1 pr-5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[13px] font-medium text-primary leading-snug">
                  {opt.label}
                </span>
                {opt.badge && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-medium ${toneBadgeClass(
                      opt.badgeTone,
                    )}`}
                  >
                    {opt.badge}
                  </span>
                )}
              </div>
              {opt.description && (
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{opt.description}</p>
              )}
            </div>
            <span
              aria-hidden="true"
              className={`absolute right-3 top-3 flex h-4.5 w-4.5 items-center justify-center rounded-full border transition-colors ${
                active
                  ? 'border-transparent bg-accent'
                  : 'border-strong/60 bg-surface/60 group-hover:border-strong'
              }`}
            >
              {active && <Check className="h-2.5 w-2.5" />}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export interface SelectableChipOption<T extends string> {
  value: T;
  label: string;
  sublabel?: string;
  icon?: React.ReactNode;
  dotClass?: string;
  title?: string;
  disabled?: boolean;
}

export interface SelectableChipGroupProps<T extends string> {
  value: T;
  options: readonly SelectableChipOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  mono?: boolean;
  size?: 'xs' | 'sm' | 'md';
  searchThreshold?: number;
  searchPlaceholder?: string;
  emptyText?: string;
  maxScrollHeightClass?: string;
  layout?: 'wrap' | 'grid';
  className?: string;
}

export function SelectableChipGroup<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  mono = false,
  size = 'sm',
  searchThreshold = 8,
  searchPlaceholder,
  emptyText,
  maxScrollHeightClass = 'max-h-44',
  layout = 'wrap',
  className = '',
}: SelectableChipGroupProps<T>) {
  const [query, setQuery] = useState('');
  const showSearch = options.length > searchThreshold;

  const filtered = useMemo(() => {
    const q = showSearch ? query.trim().toLowerCase() : '';
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.sublabel?.toLowerCase().includes(q) ?? false),
    );
  }, [options, query, showSearch]);

  const tabStop = radioTabStop(filtered, value);

  const sizeCls =
    size === 'xs'
      ? 'px-2 py-1 text-[11.5px] gap-1.5 rounded-lg'
      : size === 'md'
        ? 'px-3 py-1.5 text-[12.5px] gap-2 rounded-xl'
        : 'px-2.5 py-1.5 text-[12px] gap-1.5 rounded-lg';

  const containerCls =
    layout === 'grid'
      ? 'grid grid-cols-1 sm:grid-cols-2 gap-1.5'
      : 'flex flex-wrap items-center gap-1.5';

  return (
    <div className={`space-y-2 ${className}`}>
      {showSearch && (
        <div className="flex h-8 items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 focus-within:border-strong">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
          <input
            type="text"
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder={searchPlaceholder ?? tr('筛选选项…')}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-primary placeholder:text-muted focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={tr('清空搜索')}
              className="text-muted hover:text-primary cursor-pointer shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <div
        role="radiogroup"
        aria-label={ariaLabel}
        className={
          showSearch
            ? `${maxScrollHeightClass} overflow-y-auto rounded-xl border border-hairline bg-canvas/55 p-2 ${containerCls}`
            : containerCls
        }
      >
        {filtered.map((opt) => {
          const active = opt.value === value;
          const isDisabled = disabled || opt.disabled;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={opt.value === tabStop ? 0 : -1}
              title={opt.title ?? opt.label}
              disabled={isDisabled}
              onClick={() => {
                if (!isDisabled) onChange(opt.value);
              }}
              onKeyDown={handleRadioArrowKey}
              className={`inline-flex max-w-full items-center border transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--accent)] ${
                layout === 'grid' ? 'w-full justify-between text-left' : ''
              } ${sizeCls} ${mono ? 'font-mono-code' : ''} ${
                active
                  ? 'border-accent bg-accent-soft text-primary font-medium shadow-[inset_0_0_0_1px_var(--accent-border)]'
                  : 'border-hairline bg-surface text-secondary hover:border-strong hover:bg-elevated/60 hover:text-primary'
              }`}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                {opt.dotClass && (
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${opt.dotClass}`} />
                )}
                <span className="truncate">{opt.label}</span>
              </span>
              {opt.sublabel && (
                <span className="truncate font-mono-code text-[10.5px] text-muted">
                  {opt.sublabel}
                </span>
              )}
              {layout === 'grid' && active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div className="col-span-full px-2 py-3 text-center text-[12px] text-muted">
            {emptyText ?? tr('无匹配选项')}
          </div>
        )}
      </div>
    </div>
  );
}

export interface MultiSelectTagOption {
  value: string;
  label: string;
  sublabel?: string;
  title?: string;
}

export interface MultiSelectTagListProps {
  values: readonly string[];
  options: readonly MultiSelectTagOption[];
  onChange: (nextValues: string[]) => void;
  ariaLabel: string;
  disabled?: boolean;
  searchThreshold?: number;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
}

export const MultiSelectTagList: React.FC<MultiSelectTagListProps> = ({
  values,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  searchThreshold = 6,
  searchPlaceholder,
  emptyText,
  className = '',
}) => {
  const [query, setQuery] = useState('');
  const selectedSet = useMemo(() => new Set(values), [values]);
  const showSearch = options.length > searchThreshold;

  const filtered = useMemo(() => {
    const q = showSearch ? query.trim().toLowerCase() : '';
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.sublabel?.toLowerCase().includes(q) ?? false),
    );
  }, [options, query, showSearch]);

  const toggleValue = (val: string) => {
    if (disabled) return;
    if (selectedSet.has(val)) {
      onChange(values.filter((item) => item !== val));
    } else {
      onChange([...values, val]);
    }
  };

  if (options.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-hairline bg-canvas/40 px-4 py-3 text-[12.5px] text-muted">
        {emptyText ?? tr('暂无选项')}
      </div>
    );
  }

  return (
    <div className={`space-y-2.5 ${className}`} role="group" aria-label={ariaLabel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11.5px] text-muted">
          {tr('已选 {0} / {1}', values.length, options.length)}
        </span>
        <div className="flex items-center gap-2 text-[11.5px]">
          {values.length < options.length && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(options.map((o) => o.value))}
              className="text-accent hover:underline disabled:opacity-45 cursor-pointer"
            >
              {tr('全选')}
            </button>
          )}
          {values.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange([])}
              className="text-muted hover:text-primary disabled:opacity-45 cursor-pointer"
            >
              {tr('清空')}
            </button>
          )}
        </div>
      </div>

      {showSearch && (
        <div className="flex h-8 items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 focus-within:border-strong">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
          <input
            type="text"
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder={searchPlaceholder ?? tr('筛选选项…')}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-primary placeholder:text-muted focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={tr('清空搜索')}
              className="text-muted hover:text-primary cursor-pointer shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="max-h-48 overflow-y-auto rounded-xl border border-hairline bg-canvas/50 p-2.5">
        <div className="flex flex-wrap gap-2">
          {filtered.map((opt) => {
            const active = selectedSet.has(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                title={opt.title ?? opt.value}
                disabled={disabled}
                onClick={() => toggleValue(opt.value)}
                className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--accent)] ${
                  active
                    ? 'border-accent bg-accent-soft text-primary font-medium'
                    : 'border-hairline bg-surface text-secondary hover:border-strong hover:text-primary'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                    active ? 'border-transparent bg-accent' : 'border-strong/70 bg-canvas'
                  }`}
                >
                  {active && <Check className="h-2.5 w-2.5" />}
                </span>
                <span className="truncate">{opt.label}</span>
                {opt.sublabel && opt.sublabel !== opt.label && (
                  <span className="truncate font-mono-code text-[10.5px] text-muted">
                    {opt.sublabel}
                  </span>
                )}
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="w-full py-2 text-center text-[12px] text-muted">
              {tr('无匹配选项')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export interface HarnessSelectorProps {
  value: HarnessClient;
  onChange: (client: HarnessClient) => void;
  ariaLabel: string;
  showMeta?: boolean;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
}

export const HarnessSelector: React.FC<HarnessSelectorProps> = ({
  value,
  onChange,
  ariaLabel,
  showMeta = false,
  compact = false,
  disabled = false,
  className = '',
}) => (
  <div
    role="radiogroup"
    aria-label={ariaLabel}
    className={`grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-2 ${className}`}
  >
    {HARNESS_CLIENTS.map((id) => {
      const meta = HARNESS_UI_META[id];
      const active = value === id;
      return (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={active}
          tabIndex={active || (!HARNESS_CLIENTS.includes(value) && HARNESS_CLIENTS[0] === id) ? 0 : -1}
          title={meta.displayName}
          disabled={disabled}
          onClick={() => onChange(id)}
          onKeyDown={handleRadioArrowKey}
          className={`group relative flex items-center gap-2.5 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--accent)] ${
            compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
          } ${
            active
              ? 'border-accent bg-accent-soft/80 ring-1 ring-[var(--accent-border)]'
              : 'border-hairline bg-canvas/55 hover:border-strong hover:bg-elevated/45'
          }`}
        >
          <span
            className={`flex shrink-0 items-center justify-center rounded-lg border ${
              compact ? 'h-7 w-7' : 'h-8 w-8'
            } ${active ? 'border-accent/40 bg-surface' : 'border-hairline bg-surface'}`}
          >
            <NodeAppIcon
              node={{ agent: { client: id, sessionId: '', role: '' }, runningApp: id }}
              className="h-4 w-4"
            />
          </span>
          <div className="min-w-0 flex-1 pr-3.5" title={meta.displayName}>
            <div className="truncate text-[12.5px] font-medium text-primary leading-tight">
              {meta.shortLabel}
            </div>
            {showMeta && (
              <div
                title={meta.noApprovalMeta ?? tr('原生免审批')}
                className="mt-0.5 truncate font-mono-code text-[10px] text-muted"
              >
                {meta.noApprovalMeta ?? tr('原生免审批')}
              </div>
            )}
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
);
