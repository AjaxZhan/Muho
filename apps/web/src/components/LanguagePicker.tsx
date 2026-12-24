import { Languages } from 'lucide-react';
import { parsePreference, setLanguage, tr, useLanguage } from '../i18n';

export function LanguagePicker({ compact = false }: { compact?: boolean }) {
  const { preference } = useLanguage();
  const label = tr('界面语言');

  return (
    <label
      title={label}
      className={compact
        ? 'relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary focus-within:ring-2 focus-within:ring-accent'
        : 'flex items-center justify-between gap-3 text-[13px] font-medium text-primary'}
    >
      <Languages aria-hidden="true" className="h-4 w-4" />
      {!compact && <span className="flex-1">{label}</span>}
      <select
        aria-label={label}
        value={preference}
        onChange={(event) => setLanguage(parsePreference(event.currentTarget.value))}
        className={compact
          ? 'absolute inset-0 h-full w-full cursor-pointer opacity-0'
          : 'cursor-pointer rounded-lg border border-hairline bg-surface px-3 py-2 text-primary'}
      >
        <option value="system">{tr('跟随系统')}</option>
        <option value="en" lang="en">English</option>
        <option value="zh-CN" lang="zh-CN">简体中文</option>
      </select>
    </label>
  );
}
