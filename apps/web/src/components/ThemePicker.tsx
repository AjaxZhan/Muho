import { tr } from '../i18n';
import React from 'react';
import { useRailPopover } from './useRailPopover';
import { Check, Palette } from 'lucide-react';
import { ThemeId } from '../types/muho';

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  tag: string;
  isDark: boolean;
  swatches: [string, string, string]; // canvas, surface, accent
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'frost-light',
    name: 'Frost Light',
    get tag() { return tr('柔光磨砂'); },
    isDark: false,
    swatches: ['#f8f8fa', '#dfdfe4', '#2463ac'],
  },
  {
    id: 'frost',
    name: 'Frost Dark',
    get tag() { return tr('柔光磨砂'); },
    isDark: true,
    swatches: ['#14181f', '#394453', '#b2d6ff'],
  },
  {
    id: 'porcelain',
    name: 'Porcelain',
    get tag() { return tr('Herdr 清爽浅色'); },
    isDark: false,
    swatches: ['#f7f7f8', '#ffffff', '#3b5bdb'],
  },
  {
    id: 'paper',
    name: 'Paper',
    get tag() { return tr('纸墨暖白'); },
    isDark: false,
    swatches: ['#f4f1ea', '#fbf9f4', '#1f7a68'],
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    get tag() { return tr('Linear 极夜'); },
    isDark: true,
    swatches: ['#090a0d', '#181b22', '#6366f1'],
  },
  {
    id: 'espresso',
    name: 'Espresso',
    get tag() { return tr('Conductor 暖暗'); },
    isDark: true,
    swatches: ['#13100f', '#241f1c', '#d99352'],
  },
  {
    id: 'nordic',
    name: 'Nordic',
    get tag() { return tr('Orca 极光冷灰'); },
    isDark: true,
    swatches: ['#11161f', '#202938', '#56b6c2'],
  },
];

export function isDarkTheme(theme: ThemeId): boolean {
  return THEMES.find((t) => t.id === theme)?.isDark ?? true;
}

interface ThemePickerProps {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
  align?: 'left' | 'right';
  compact?: boolean;
  direction?: 'down' | 'up';
}

export const ThemePicker: React.FC<ThemePickerProps> = ({
  theme,
  onChange,
  align = 'right',
  compact = false,
  direction = 'down',
}) => {
  const { open, setOpen, container, trigger } = useRailPopover();
  const current = THEMES.find((t) => t.id === theme) ?? THEMES[0]!;

  return (
    <div ref={container} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={tr('切换主题（当前：{0} · {1}）', current.name, current.tag)}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface hover:bg-elevated transition-colors cursor-pointer ${
          compact ? 'h-7 w-7 justify-center' : 'h-7 px-2 text-[11.5px] text-secondary hover:text-primary'
        }`}
      >
        {compact ? (
          <Palette className="h-3.5 w-3.5 text-secondary" />
        ) : (
          <>
            <span className="flex items-center -space-x-1">
              {current.swatches.map((hex, i) => (
                <span
                  key={i}
                  style={{ backgroundColor: hex }}
                  className="h-2.5 w-2.5 rounded-full ring-1 ring-black/20 dark:ring-white/15"
                />
              ))}
            </span>
            <span className="font-medium text-primary hidden sm:inline">{current.name}</span>
          </>
        )}
      </button>

      {open && (
        <div
          className={`muho-popover absolute z-50 w-56 max-h-[65vh] overflow-y-auto rounded-xl border border-strong bg-surface p-1.5 shadow-xl ${
            direction === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } ${align === 'left' ? 'left-0' : 'right-0'}`}
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {tr('外观主题 ({0})', THEMES.length)}
          </div>
          <div className="space-y-0.5">
            {THEMES.map((item) => {
              const active = item.id === theme;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onChange(item.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-elevated text-primary' : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="flex items-center -space-x-1 shrink-0">
                      {item.swatches.map((hex, idx) => (
                        <span
                          key={idx}
                          style={{ backgroundColor: hex }}
                          className="h-3 w-3 rounded-full ring-1 ring-black/20 dark:ring-white/15"
                        />
                      ))}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium leading-tight text-primary">
                        {item.name}
                      </div>
                      <div className="text-[10px] text-muted leading-tight mt-0.5">
                        {item.tag}
                      </div>
                    </div>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
