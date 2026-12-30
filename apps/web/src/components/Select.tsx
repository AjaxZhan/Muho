import { tr } from '../i18n';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  dotClass?: string;
  meta?: string;
  depth?: number;
  title?: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'default' | 'ghost';
  mono?: boolean;
  align?: 'left' | 'right';
  className?: string;
  allowCustom?: boolean;
  customPlaceholder?: string;
  searchable?: boolean;
  minMenuWidth?: number;
}

export const Select: React.FC<SelectProps> = ({
  value,
  options,
  onChange,
  placeholder = tr('请选择'),
  disabled = false,
  size = 'md',
  variant = 'default',
  mono = false,
  align = 'left',
  className = '',
  allowCustom = false,
  customPlaceholder = tr('输入自定义值…'),
  searchable,
  minMenuWidth,
}) => {
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [customDraft, setCustomDraft] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 160,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const showSearch = searchable ?? options.length >= 8;
  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.meta?.toLowerCase().includes(q) ?? false),
    );
  }, [options, searchQuery]);

  const selected = options.find((o) => o.value === value);
  const displayLabel = selected?.label ?? (value ? value : placeholder);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, minMenuWidth ?? (size === 'xs' ? 144 : 168));
    const estHeight = Math.min(
      320,
      options.length * 32 + (showSearch ? 42 : 0) + (allowCustom ? 52 : 16),
    );
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estHeight && rect.top > estHeight;
    let left = align === 'right' ? rect.right - menuWidth : rect.left;
    if (left + menuWidth > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - menuWidth - 8);
    }
    if (left < 8) left = 8;
    setPos({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left,
      width: menuWidth,
      openUp,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, options.length]);

  useEffect(() => {
    if (!open) {
      setSearchQuery('');
      return;
    }
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open]);

  const sizeClass =
    size === 'xs'
      ? 'h-6 px-1.5 text-[10.5px] gap-1 rounded-md'
      : size === 'sm'
      ? 'h-7 px-2 text-[11.5px] gap-1.5 rounded-lg'
      : 'h-8 px-2.5 text-[12px] gap-1.5 rounded-lg';

  const variantClass =
    variant === 'ghost'
      ? 'border border-transparent bg-transparent hover:bg-elevated/80 hover:border-hairline text-secondary hover:text-primary'
      : 'border border-hairline bg-surface hover:border-strong text-primary';

  const commitCustom = () => {
    const trimmed = customDraft.trim();
    if (!trimmed) return;
    onChange(trimmed);
    setCustomDraft('');
    setOpen(false);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setOpen((v) => !v);
        }}
        className={`inline-flex items-center justify-between transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass} ${variantClass} ${
          mono ? 'font-mono-code' : ''
        } ${open ? 'border-accent' : ''} ${className}`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {selected?.dotClass && (
            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${selected.dotClass}`} />
          )}
          <span className={`truncate ${!selected && !value ? 'text-muted' : ''}`}>
            {displayLabel}
          </span>
        </span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              transform: pos.openUp ? 'translateY(-100%)' : undefined,
            }}
            className="z-[90] overflow-hidden rounded-xl border border-strong bg-surface shadow-xl"
          >
            {showSearch && (
              <div className="border-b border-hairline bg-elevated/35 p-1.5 flex items-center gap-1.5">
                <Search className="h-3 w-3 text-muted shrink-0 ml-1" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('搜索…')}
                  className="flex-1 min-w-0 bg-transparent text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
                />
              </div>
            )}
            <div className="max-h-56 overflow-y-auto p-1 space-y-0.5">
              {filteredOptions.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    title={opt.title}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-accent-soft text-primary font-medium'
                        : 'text-primary hover:bg-elevated'
                    } ${mono ? 'font-mono-code text-[11.5px]' : ''}`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0 truncate">
                      {!!opt.depth && (
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-muted"
                          style={{ marginLeft: Math.min(opt.depth - 1, 6) * 12 }}
                        >
                          └
                        </span>
                      )}
                      {opt.dotClass && (
                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${opt.dotClass}`} />
                      )}
                      <span className="truncate">{opt.label}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0 max-w-[45%]">
                      {opt.meta && (
                        <span className="truncate font-mono-code text-[10px] text-muted">
                          {opt.meta}
                        </span>
                      )}
                      {active && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                    </span>
                  </button>
                );
              })}
              {filteredOptions.length === 0 && (
                <div className="px-2.5 py-3 text-center text-[11.5px] text-muted">{tr('无匹配项')}</div>
              )}
            </div>

            {allowCustom && (
              <div className="border-t border-hairline bg-elevated/35 p-1.5 flex items-center gap-1">
                <input
                  value={customDraft}
                  onChange={(e) => setCustomDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitCustom();
                    }
                  }}
                  placeholder={customPlaceholder}
                  className="flex-1 min-w-0 rounded-md border border-hairline bg-surface px-2 py-1 font-mono-code text-[11px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!customDraft.trim()}
                  onClick={commitCustom}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent hover:opacity-90 disabled:opacity-35 cursor-pointer"
                  title={tr('使用自定义值')}
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
