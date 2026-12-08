import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  dotClass?: string;
  meta?: string;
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
}

export const Select: React.FC<SelectProps> = ({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  size = 'md',
  variant = 'default',
  mono = false,
  align = 'left',
  className = '',
  allowCustom = false,
  customPlaceholder = '输入自定义值…',
}) => {
  const [open, setOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 160,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);
  const displayLabel = selected?.label ?? (value ? value : placeholder);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, size === 'xs' ? 144 : 168);
    const estHeight = Math.min(280, options.length * 32 + (allowCustom ? 52 : 16));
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
    if (!open) return;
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
            <div className="max-h-56 overflow-y-auto p-1 space-y-0.5">
              {options.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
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
                      {opt.dotClass && (
                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${opt.dotClass}`} />
                      )}
                      <span className="truncate">{opt.label}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      {opt.meta && (
                        <span className="font-mono-code text-[10px] text-muted">{opt.meta}</span>
                      )}
                      {active && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
                    </span>
                  </button>
                );
              })}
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
                  title="使用该机器"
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
