import { tr } from '../i18n';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  menuClassName?: string;
  allowCustom?: boolean;
  customPlaceholder?: string;
  searchable?: boolean;
  minMenuWidth?: number;
  ariaLabel?: string;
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
  menuClassName = '',
  allowCustom = false,
  customPlaceholder = tr('输入自定义值…'),
  searchable,
  minMenuWidth,
  ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [customDraft, setCustomDraft] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    openUp: boolean;
  }>({
    top: 0,
    left: 0,
    width: 160,
    maxHeight: 320,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);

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

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const selectOption = useCallback(
    (nextValue: string, restoreFocus = false) => {
      onChange(nextValue);
      closeMenu(restoreFocus);
    },
    [onChange, closeMenu],
  );

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxViewportWidth = Math.max(120, window.innerWidth - 16);
    const menuWidth = Math.min(
      Math.max(rect.width, minMenuWidth ?? (size === 'xs' ? 144 : 168)),
      maxViewportWidth,
    );
    const estHeight = Math.min(
      320,
      options.length * 32 + (showSearch ? 42 : 0) + (allowCustom ? 52 : 16),
    );
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const availableHeight = Math.max(140, Math.min(360, openUp ? spaceAbove - 4 : spaceBelow - 4));
    let left = align === 'right' ? rect.right - menuWidth : rect.left;
    if (left + menuWidth > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - menuWidth - 8);
    }
    if (left < 8) left = 8;
    setPos({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left,
      width: menuWidth,
      maxHeight: availableHeight,
      openUp,
    });
  }, [align, allowCustom, minMenuWidth, options.length, showSearch, size]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    updatePosition();
  }, [open, disabled, options.length, updatePosition]);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    if (showSearch) {
      searchInputRef.current?.focus();
    } else {
      menuRef.current?.focus();
    }
  }, [open, disabled, showSearch]);

  useEffect(() => {
    if (!open) {
      setSearchQuery('');
      setHighlightedIndex(-1);
      return;
    }
    const idx = filteredOptions.findIndex((o) => o.value === value);
    setHighlightedIndex(idx >= 0 ? idx : filteredOptions.length > 0 ? 0 : -1);
  }, [open, filteredOptions, value]);

  useEffect(() => {
    if (!open || highlightedIndex < 0) return;
    const optionEl = listRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex}"]`,
    );
    optionEl?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex]);

  useEffect(() => {
    if (!open || disabled) return;

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
        return;
      }
      if (e.key === 'Tab') {
        if (allowCustom && !e.shiftKey && document.activeElement !== customInputRef.current) {
          e.preventDefault();
          customInputRef.current?.focus();
          return;
        }
        if (e.shiftKey && showSearch && document.activeElement === customInputRef.current) {
          e.preventDefault();
          searchInputRef.current?.focus();
          return;
        }
        closeMenu(true);
        return;
      }
      if (document.activeElement === customInputRef.current) return;
      if (e.key === 'ArrowDown') {
        if (filteredOptions.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex((prev) => (prev + 1) % filteredOptions.length);
      } else if (e.key === 'ArrowUp') {
        if (filteredOptions.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex((prev) =>
          prev <= 0 ? filteredOptions.length - 1 : prev - 1,
        );
      } else if (e.key === 'Home' && document.activeElement !== searchInputRef.current) {
        if (filteredOptions.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex(0);
      } else if (e.key === 'End' && document.activeElement !== searchInputRef.current) {
        if (filteredOptions.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        setHighlightedIndex(filteredOptions.length - 1);
      } else if (e.key === 'Enter') {
        const picked =
          highlightedIndex >= 0 ? filteredOptions[highlightedIndex] : filteredOptions[0];
        e.preventDefault();
        e.stopPropagation();
        if (picked) selectOption(picked.value, true);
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
  }, [open, disabled, filteredOptions, highlightedIndex, closeMenu, selectOption, updatePosition]);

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
    closeMenu(true);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open && !disabled}
        title={selected?.title ?? displayLabel}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (disabled || open) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
        className={`inline-flex min-w-0 items-center justify-between transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass} ${variantClass} ${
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
        !disabled &&
        createPortal(
          <div
            ref={menuRef}
            tabIndex={-1}
            data-muho-select-menu="true"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
              transform: pos.openUp ? 'translateY(-100%)' : undefined,
            }}
            className={`z-[1000] flex flex-col overflow-hidden rounded-xl border border-strong bg-surface shadow-xl focus:outline-none ${menuClassName}`}
          >
            {showSearch && (
              <div className="shrink-0 border-b border-hairline bg-elevated/35 p-1.5 flex items-center gap-1.5">
                <Search className="h-3 w-3 text-muted shrink-0 ml-1" />
                <input
                  ref={searchInputRef}
                  aria-label={tr('搜索选项')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('搜索…')}
                  className="flex-1 min-w-0 bg-transparent text-[11.5px] text-primary placeholder:text-muted focus:outline-none"
                />
              </div>
            )}
            <div
              ref={listRef}
              role="listbox"
              aria-label={ariaLabel}
              className="min-h-0 flex-1 max-h-56 overflow-y-auto p-1 space-y-0.5"
            >
              {filteredOptions.map((opt, idx) => {
                const active = opt.value === value;
                const highlighted = idx === highlightedIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-option-index={idx}
                    title={opt.title}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => selectOption(opt.value, true)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-accent-soft text-primary font-medium'
                        : highlighted
                          ? 'bg-elevated text-primary'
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
              <div className="shrink-0 border-t border-hairline bg-elevated/35 p-1.5 flex items-center gap-1">
                <input
                  ref={customInputRef}
                  value={customDraft}
                  onChange={(e) => setCustomDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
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
