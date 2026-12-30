import { tr } from '../i18n';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Folder,
  FolderOpen,
  FolderPlus,
  ChevronRight,
  ChevronDown,
  CornerLeftUp,
  Home,
  Search,
  Check,
  Loader2,
  Eye,
  EyeOff,
  Lock,
  AlertCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import { daemonApi, DirectoryListingResult } from '../api/daemonClient';
import { shortHost } from './StatusBadge';

interface DirectoryPickerProps {
  value: string;
  machine: string;
  liveMode?: boolean;
  disabled?: boolean;
  placeholder?: string;
  size?: 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
  allowClear?: boolean;
  /** Immediate selection is retained for the original Node workspace picker. */
  selectOnNavigate?: boolean;
  onChange: (path: string) => void;
}

interface BreadcrumbSegment {
  label: string;
  path: string;
}

function buildBreadcrumbs(absPath: string): BreadcrumbSegment[] {
  if (!absPath || absPath === '/') {
    return [{ label: '/', path: '/' }];
  }
  const clean = absPath.replace(/\\/g, '/');
  const root = clean.match(/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?)/i)?.[0] ?? '/';
  const parts = clean.slice(root.length).split('/').filter(Boolean);
  const segs: BreadcrumbSegment[] = [{ label: root, path: root }];
  let acc = root.replace(/\/$/, '');
  for (const part of parts) {
    acc += `/${part}`;
    segs.push({ label: part, path: acc });
  }
  return segs;
}

function shortenPath(p: string): string {
  if (!p) return '';
  const homeMatch = /^\/(?:Users|home)\/[^/]+(\/.*)?$/.exec(p);
  if (homeMatch) {
    return `~${homeMatch[1] ?? ''}`;
  }
  return p;
}

export const DirectoryPicker: React.FC<DirectoryPickerProps> = ({
  value,
  machine,
  liveMode = false,
  disabled = false,
  placeholder = tr('选择工作目录…'),
  size = 'md',
  ariaLabel,
  className = '',
  allowClear = false,
  selectOnNavigate = true,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listing, setListing] = useState<DirectoryListingResult | null>(null);
  const [filterText, setFilterText] = useState('');
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [showHidden, setShowHidden] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);

  const triggerWrapRef = useRef<HTMLDivElement>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLFieldSetElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const newNameRef = useRef<string | null>(null);
  const fetchSeqRef = useRef(0);

  newNameRef.current = newName;

  const closePicker = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerBtnRef.current?.focus();
    }
  }, []);

  const loadDirectory = useCallback(
    async (
      targetPath?: string,
      hidden = showHidden,
      options?: { commitOnSuccess?: boolean },
    ): Promise<DirectoryListingResult | null> => {
      if (!liveMode) return null;
      const seq = ++fetchSeqRef.current;
      setLoading(true);
      setNewName(null);
      setError(null);
      try {
        const res = await daemonApi.listDirs(machine || 'local', targetPath, hidden);
        if (seq !== fetchSeqRef.current) return null;
        setListing(res);
        setFilterText('');
        setHighlightedIdx(-1);
        if (res.fallback_from && res.fallback_from !== res.path) {
          setNotice(tr('路径 {0} 不存在，已定位至 {1}', shortenPath(res.fallback_from), shortenPath(res.path)));
        } else {
          setNotice(null);
        }
        if (options?.commitOnSuccess && !res.fallback_from) {
          onChange(res.path);
        }
        return res;
      } catch (err) {
        if (seq !== fetchSeqRef.current) return null;
        const typedErr = err as Error & { kind?: string; status?: number };
        const msg =
          typedErr.kind === 'permission_denied' || typedErr.status === 403
            ? typedErr.message || tr('无权限访问目录 {0}', targetPath ?? '')
            : typedErr instanceof Error
              ? typedErr.message
              : tr('无法读取目录');
        setError(msg);
        setNotice(null);
        return null;
      } finally {
        if (seq === fetchSeqRef.current) setLoading(false);
      }
    },
    [liveMode, machine, onChange, showHidden]
  );

  const cancelCreate = useCallback(() => {
    setNewName(null);
    setError(null);
    filterInputRef.current?.focus();
  }, []);

  const createDirectory = async () => {
    if (!listing || !newName?.trim() || loading || creating || disabled) return;
    const seq = ++fetchSeqRef.current;
    setCreating(true);
    setError(null);
    try {
      const result = await daemonApi.createDir(listing.machine, listing.path, newName);
      if (seq !== fetchSeqRef.current) return;
      if (result?.machine !== listing.machine || !result.path) {
        throw new Error(tr('未收到创建结果，请重新打开目录确认'));
      }
      onChange(result.path);
      closePicker(true);
    } catch (err) {
      if (seq === fetchSeqRef.current) {
        setError(err instanceof Error ? err.message : tr('创建目录失败'));
      }
    } finally {
      if (seq === fetchSeqRef.current) setCreating(false);
    }
  };

  const updatePosition = useCallback(() => {
    const el = triggerWrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popWidth = Math.min(Math.max(rect.width, 360), Math.max(240, window.innerWidth - 24));
    const popHeight = 360;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < popHeight + 12 && rect.top > spaceBelow;
    const left = Math.min(
      Math.max(12, rect.left),
      Math.max(12, window.innerWidth - popWidth - 12)
    );
    setCoords({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left,
      width: popWidth,
      openUp,
    });
  }, []);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    updatePosition();
  }, [open, disabled, updatePosition]);

  useLayoutEffect(() => {
    if (!open || disabled || !liveMode) return;
    if (!creating && newName !== null) {
      nameInputRef.current?.focus();
    } else if (coords) {
      filterInputRef.current?.focus();
    }
  }, [open, disabled, liveMode, Boolean(coords), newName === null, creating]);

  useEffect(() => {
    // Switching execution machine invalidates any cached or in-flight directory listing.
    ++fetchSeqRef.current;
    setListing(null);
    setError(null);
    setNotice(null);
    setFilterText('');
    setHighlightedIdx(-1);
    setNewName(null);
    setCreating(false);
    setLoading(false);
  }, [machine]);

  useEffect(() => {
    if (!open || disabled || !liveMode) return;
    setCreating(false);
    void loadDirectory(value || undefined);

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerWrapRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (newNameRef.current !== null) {
          cancelCreate();
        } else {
          closePicker(true);
        }
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      // Ignore late replies after closing the picker or switching machines.
      ++fetchSeqRef.current;
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, machine, disabled, liveMode]);

  const filteredDirs = useMemo(() => {
    const dirs = listing?.dirs ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return dirs;
    return dirs.filter((d) => d.name.toLowerCase().includes(q));
  }, [listing, filterText]);

  useEffect(() => {
    setHighlightedIdx((prev) => {
      if (filteredDirs.length === 0) return -1;
      if (prev >= filteredDirs.length) return filteredDirs.length - 1;
      return prev;
    });
  }, [filteredDirs.length]);

  useEffect(() => {
    if (!open || highlightedIdx < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-dir-index="${highlightedIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIdx]);

  const handleOpenDir = useCallback(
    (dir: DirectoryListingResult['dirs'][number]) => {
      if (dir.accessible === false) {
        setNotice(null);
        setError(tr('无权限访问目录 "{0}"', dir.path));
        return;
      }
      void loadDirectory(dir.path, showHidden, { commitOnSuccess: selectOnNavigate });
    },
    [loadDirectory, showHidden, selectOnNavigate],
  );

  const breadcrumbs = useMemo(
    () => buildBreadcrumbs(listing?.path ?? value),
    [listing?.path, value]
  );

  const heightCls = size === 'sm' ? 'h-7 text-[12px]' : 'h-9 text-[13px]';

  // Demo / offline mode fallback: editable input
  if (!liveMode) {
    return (
      <input
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${heightCls} w-full min-w-0 rounded-lg border border-hairline bg-canvas px-2.5 font-mono-code text-primary focus:border-accent focus:outline-none disabled:opacity-55 ${className}`}
      />
    );
  }

  return (
    <>
      <div
        ref={triggerWrapRef}
        className={`flex w-full min-w-0 items-center rounded-lg border bg-canvas transition-colors ${heightCls} ${
          open ? 'border-accent' : 'border-hairline hover:border-strong'
        } ${disabled ? 'opacity-55 pointer-events-none' : ''} ${className}`}
      >
        <button
          ref={triggerBtnRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open && !disabled}
          onClick={() => setOpen((v) => !v)}
          onKeyDown={(e) => {
            if (disabled || open) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(true);
            }
          }}
          title={value || placeholder}
          className="flex flex-1 min-w-0 h-full items-center gap-2 px-2.5 text-left cursor-pointer disabled:cursor-not-allowed"
        >
          <FolderOpen className="h-3.5 w-3.5 text-muted shrink-0" />
          <span className="flex-1 min-w-0 truncate font-mono-code text-primary">
            {value ? shortenPath(value) : <span className="text-muted">{placeholder}</span>}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${
              open ? 'rotate-180 text-primary' : ''
            }`}
          />
        </button>
        {allowClear && Boolean(value) && !disabled && (
          <button
            type="button"
            aria-label={tr('清除目录')}
            title={tr('清除目录')}
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            className="flex h-full items-center justify-center pr-2 pl-1 text-muted hover:text-primary cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {open &&
        !disabled &&
        coords &&
        createPortal(
          <fieldset
            ref={popoverRef}
            data-muho-directory-picker="true"
            disabled={creating}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              maxHeight: Math.max(200, (coords.openUp ? coords.top : window.innerHeight - coords.top) - 8),
              left: coords.left,
              width: coords.width,
              transform: coords.openUp ? 'translateY(-100%)' : undefined,
              zIndex: 1000,
            }}
            className="flex min-w-0 flex-col rounded-xl border border-strong bg-surface shadow-2xl overflow-hidden"
          >
            {/* Breadcrumb Path Bar */}
            <div className="flex items-center gap-1 border-b border-hairline bg-rail/70 px-2.5 py-2">
              {listing?.home && (
                <button
                  type="button"
                  onClick={() => void loadDirectory(listing.home!)}
                  title={tr('回到主目录 (~)')}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <Home className="h-3.5 w-3.5" />
                </button>
              )}
              {listing?.parent && (
                <button
                  type="button"
                  onClick={() => void loadDirectory(listing.parent!)}
                  title={tr('返回上一级')}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <CornerLeftUp className="h-3.5 w-3.5" />
                </button>
              )}

              <div className="flex flex-1 min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar font-mono-code text-[12px]">
                {breadcrumbs.map((seg, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={seg.path}>
                      {idx > 0 && <ChevronRight className="h-3 w-3 text-muted shrink-0" />}
                      <button
                        type="button"
                        onClick={() => void loadDirectory(seg.path)}
                        className={`shrink-0 rounded px-1.5 py-0.5 transition-colors cursor-pointer ${
                          isLast
                            ? 'bg-elevated font-semibold text-primary'
                            : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                        }`}
                      >
                        {seg.label}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowHidden(!showHidden);
                  void loadDirectory(listing?.path || value || undefined, !showHidden);
                }}
                title={showHidden ? tr('隐藏点目录') : tr('显示隐藏目录')}
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer ${
                  showHidden
                    ? 'bg-elevated text-primary'
                    : 'text-muted hover:bg-elevated hover:text-primary'
                }`}
              >
                {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
            </div>

            {/* Quick Filter */}
            <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5 bg-canvas/60">
              <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10.5px] text-secondary">
                {shortHost(machine || 'local')}
              </span>
              <Search className="h-3.5 w-3.5 text-muted shrink-0" />
              <input
                ref={filterInputRef}
                value={filterText}
                onChange={(e) => {
                  setFilterText(e.target.value);
                  setHighlightedIdx(-1);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'ArrowDown') {
                    if (filteredDirs.length === 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setHighlightedIdx((prev) => (prev + 1) % filteredDirs.length);
                  } else if (e.key === 'ArrowUp') {
                    if (filteredDirs.length === 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setHighlightedIdx((prev) =>
                      prev <= 0 ? filteredDirs.length - 1 : prev - 1,
                    );
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (loading) return;
                    const picked =
                      highlightedIdx >= 0
                        ? filteredDirs[highlightedIdx]
                        : filteredDirs.length === 1
                          ? filteredDirs[0]
                          : undefined;
                    if (picked) {
                      handleOpenDir(picked);
                    } else if (listing?.path && !filterText.trim()) {
                      onChange(listing.path);
                      closePicker(true);
                    }
                  }
                }}
                placeholder={tr('筛选当前子目录…')}
                className="flex-1 min-w-0 bg-transparent text-[12.5px] text-primary placeholder:text-muted focus:outline-none"
              />
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted shrink-0" />}
            </div>

            {/* Inline Permission Error / Fallback Notice Banner */}
            {error && listing && (
              <div className="flex items-start gap-2 border-b border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span role="alert" className="flex-1 break-all">{error}</span>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="shrink-0 text-rose-600/80 hover:text-rose-700 dark:text-rose-300 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {!error && notice && (
              <div className="flex items-start gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11.5px] text-amber-800 dark:text-amber-300">
                <span className="flex-1 break-all">{notice}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="shrink-0 opacity-75 hover:opacity-100 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* Subdirectory Drill-Down List */}
            <div ref={listRef} className="max-h-[208px] min-h-0 overflow-y-auto p-1.5">
              {error && !listing ? (
                <div className="px-3 py-6 text-center space-y-2.5">
                  <div
                    role="alert"
                    className="inline-flex items-center gap-1.5 text-[12.5px] text-rose-600 dark:text-rose-400 break-all"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadDirectory(value || undefined, showHidden)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-canvas px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>{tr('重试')}</span>
                    </button>
                    {Boolean(value) && value !== '~' && (
                      <button
                        type="button"
                        onClick={() => void loadDirectory('~', showHidden)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-canvas px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                      >
                        <Home className="h-3.5 w-3.5" />
                        <span>{tr('回到主目录 (~)')}</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : filteredDirs.length === 0 && !loading ? (
                <div className="px-3 py-6 text-center text-[12.5px] text-muted">
                  {filterText.trim() ? tr('无匹配子目录') : tr('当前目录下没有子文件夹')}
                </div>
              ) : (
                filteredDirs.map((dir, idx) => {
                  const locked = dir.accessible === false;
                  const highlighted = idx === highlightedIdx;
                  return (
                    <button
                      key={dir.path}
                      type="button"
                      data-dir-index={idx}
                      onMouseEnter={() => setHighlightedIdx(idx)}
                      onClick={() => handleOpenDir(dir)}
                      title={locked ? tr('无权限访问 {0}', dir.path) : dir.path}
                      className={`group flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors cursor-pointer ${
                        locked
                          ? highlighted
                            ? 'text-muted bg-rose-500/8'
                            : 'text-muted hover:bg-rose-500/8'
                          : highlighted
                            ? 'text-primary bg-elevated'
                            : 'text-primary hover:bg-elevated'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Folder
                          className={`h-3.5 w-3.5 shrink-0 ${
                            locked ? 'text-muted/70' : 'text-secondary'
                          }`}
                        />
                        <span className="truncate font-mono-code">{dir.name}</span>
                      </span>
                      {locked ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted shrink-0">
                          <Lock className="h-3 w-3" />
                          <span>{tr('无权限')}</span>
                        </span>
                      ) : (
                        <ChevronRight
                          className={`h-3.5 w-3.5 text-muted shrink-0 transition-opacity ${
                            highlighted ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            <div className="border-t border-hairline bg-rail/60 px-3 py-2">
              <div
                title={listing?.path ?? value}
                className="mb-1.5 truncate font-mono-code text-[11.5px] text-secondary"
              >
                {shortenPath(listing?.path ?? value)}
              </div>
              {newName === null ? (
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <button
                    type="button"
                    disabled={loading || !listing}
                    onClick={() => {
                      setError(null);
                      setNewName('');
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer disabled:opacity-50"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    {tr('新建目录')}
                  </button>
                  <button
                    type="button"
                    disabled={loading || !listing}
                    onClick={() => {
                      if (listing) onChange(listing.path);
                      closePicker(true);
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[12px] font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {tr('选择此目录')}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <input
                    ref={nameInputRef}
                    aria-label={tr('新目录名称')}
                    placeholder={tr('新目录名称')}
                    value={newName}
                    onChange={(e) => {
                      setNewName(e.target.value);
                      setError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        void createDirectory();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelCreate();
                      }
                    }}
                    className="h-7 min-w-0 flex-1 rounded-md border border-hairline bg-canvas px-2 text-[12px] text-primary focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={cancelCreate}
                    className="h-7 px-1 text-[12px] text-secondary hover:text-primary cursor-pointer"
                  >
                    {tr('取消')}
                  </button>
                  <button
                    type="button"
                    disabled={!newName.trim() || creating}
                    onClick={() => void createDirectory()}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[12px] font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
                  >
                    {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {creating ? tr('创建中…') : tr('创建并选择')}
                  </button>
                </div>
              )}
            </div>
          </fieldset>,
          document.body
        )}
    </>
  );
};
