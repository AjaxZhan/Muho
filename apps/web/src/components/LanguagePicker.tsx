import { Languages } from 'lucide-react';
import { parsePreference, setLanguage, tr, useLanguage, type LanguagePreference } from '../i18n';
import { SegmentedControl } from './SettingsControls';

export function LanguagePicker({
  compact = false,
  variant = 'segmented',
}: {
  compact?: boolean;
  variant?: 'segmented' | 'select';
}) {
  const { preference } = useLanguage();
  const label = tr('界面语言');

  if (compact) {
    return (
      <label
        title={label}
        className="relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary focus-within:ring-2 focus-within:ring-accent"
      >
        <Languages aria-hidden="true" className="h-4 w-4" />
        <select
          aria-label={label}
          value={preference}
          onChange={(event) => setLanguage(parsePreference(event.currentTarget.value))}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        >
          <option value="system">{tr('跟随系统')}</option>
          <option value="en" lang="en">English</option>
          <option value="zh-CN" lang="zh-CN">简体中文</option>
        </select>
      </label>
    );
  }

  if (variant === 'select') {
    return (
      <label
        title={label}
        className="flex items-center justify-between gap-3 text-[13px] font-medium text-primary"
      >
        <Languages aria-hidden="true" className="h-4 w-4" />
        <span className="flex-1">{label}</span>
        <select
          aria-label={label}
          value={preference}
          onChange={(event) => setLanguage(parsePreference(event.currentTarget.value))}
          className="cursor-pointer rounded-lg border border-hairline bg-surface px-3 py-2 text-primary"
        >
          <option value="system">{tr('跟随系统')}</option>
          <option value="en" lang="en">English</option>
          <option value="zh-CN" lang="zh-CN">简体中文</option>
        </select>
      </label>
    );
  }

  return (
    <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated/80 text-secondary">
          <Languages aria-hidden="true" className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-primary">{label}</div>
          <div className="text-[12px] text-muted">{tr('仅影响工作台内置文案，保留终端与消息原文')}</div>
        </div>
      </div>
      <SegmentedControl<LanguagePreference>
        ariaLabel={label}
        value={preference}
        onChange={(next) => setLanguage(next)}
        wrap
        className="shrink-0 self-start lg:self-auto"
        options={[
          { value: 'system', label: tr('跟随系统') },
          { value: 'en', label: 'English', lang: 'en' },
          { value: 'zh-CN', label: '简体中文', lang: 'zh-CN' },
        ]}
      />
    </div>
  );
}
