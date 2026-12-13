import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Folder,
  FolderOpen,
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
  const clean = absPath.replace(/\/+$/, '');
  const parts = clean.split('/').filter(Boolean);
  const segs: BreadcrumbSegment[] = [{ label: '/', path: '/' }];
  let acc = '';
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
  placeholder = '选择工作目录…',
  size = 'md',
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listing, setListing] = useState<DirectoryListingResult | null>(null);
  const [filterText, setFilterText] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const fetchSeqRef = useRef(0);

  const loadDirectory = useCallback(
    async (
      targetPath?: string,
      hidden = showHidden,
      options?: { commitOnSuccess?: boolean },
    ): Promise<DirectoryListingResult | null> => {
      if (!liveMode) return null;
      const seq = ++fetchSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await daemonApi.listDirs(machine || 'local', targetPath, hidden);
        if (seq !== fetchSeqRef.current) return null;
        setListing(res);
        setFilterText('');
        if (res.fallback_from && res.fallback_from !== res.path) {
          setNotice(`路径 ${shortenPath(res.fallback_from)} 不存在，已定位至 ${shortenPath(res.path)}`);
        } else {
          setNotice(null);
        }
        if (options?.commitOnSuccess) {
          onChange(res.path);
        }
        return res;
      } catch (err) {
        if (seq !== fetchSeqRef.current) return null;
        const typedErr = err as Error & { kind?: string; status?: number };
        const msg =
          typedErr.kind === 'permission_denied' || typedErr.status === 403
            ? typedErr.message || `无权限访问目录 ${targetPath ?? ''}`
            : typedErr instanceof Error
              ? typedErr.message
              : '无法读取目录';
        setError(msg);
        setNotice(null);
        return null;
      } finally {
        if (seq === fetchSeqRef.current) setLoading(false);
      }
    },
    [liveMode, machine, onChange, showHidden]
  );

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popWidth = Math.max(rect.width, 360);
    const popHeight = 336;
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

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    setListing(null);
    setError(null);
    setNotice(null);
  }, [machine]);

  useEffect(() => {
    if (!open) return;
    void loadDirectory(value || undefined, showHidden);
    const raf = requestAnimationFrame(() => filterInputRef.current?.focus());

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onScrollOrResize = () => updatePosition();

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, machine, showHidden]);

  const filteredDirs = useMemo(() => {
    const dirs = listing?.dirs ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return dirs;
    return dirs.filter((d) => d.name.toLowerCase().includes(q));
  }, [listing, filterText]);

  const breadcrumbs = useMemo(
    () => buildBreadcrumbs(listing?.path ?? value),
    [listing?.path, value]
  );

  const heightCls = size === 'sm' ? 'h-7 text-[12px]' : 'h-9 text-[13px]';

  // Demo mode fallback: simple editable input
  if (!liveMode) {
    return (
      <input
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${heightCls} w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono-code text-primary focus:border-accent focus:outline-none disabled:opacity-55`}
      />
    );
  }

  return (
    <>
      <div
        ref={triggerRef}
        className={`flex w-full items-center rounded-lg border bg-canvas transition-colors ${heightCls} ${
          open ? 'border-accent' : 'border-hairline hover:border-strong'
        } ${disabled ? 'opacity-55 pointer-events-none' : ''}`}
      >
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          title={value || placeholder}
          className="flex flex-1 min-w-0 h-full items-center gap-2 px-2.5 text-left cursor-pointer"
        >
          <FolderOpen className="h-3.5 w-3.5 text-muted shrink-0" />
          <span className="truncate font-mono-code text-primary">
            {value ? shortenPath(value) : <span className="text-muted">{placeholder}</span>}
          </span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          title="浏览并选择目录"
          className="flex h-full items-center justify-center px-2 text-muted hover:text-primary cursor-pointer shrink-0"
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180 text-primary' : ''}`}
          />
        </button>
      </div>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              transform: coords.openUp ? 'translateY(-100%)' : undefined,
              zIndex: 1000,
            }}
            className="flex flex-col rounded-xl border border-strong bg-surface shadow-2xl overflow-hidden"
          >
            {/* Breadcrumb Path Bar */}
            <div className="flex items-center gap-1 border-b border-hairline bg-rail/70 px-2.5 py-2">
              {listing?.home && (
                <button
                  type="button"
                  onClick={() => void loadDirectory(listing.home!)}
                  title="回到主目录 (~)"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <Home className="h-3.5 w-3.5" />
                </button>
              )}
              {listing?.parent && (
                <button
                  type="button"
                  onClick={() => void loadDirectory(listing.parent!)}
                  title="返回上一级"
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
                onClick={() => setShowHidden((v) => !v)}
                title={showHidden ? '隐藏点目录' : '显示隐藏目录'}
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
                onChange={(e) => setFilterText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (filteredDirs.length === 1 && filteredDirs[0]) {
                      const next = filteredDirs[0];
                      void loadDirectory(next.path, showHidden, { commitOnSuccess: true });
                    } else if (listing?.path) {
                      onChange(listing.path);
                      setOpen(false);
                    }
                  }
                }}
                placeholder="筛选当前子目录…"
                className="flex-1 bg-transparent text-[12.5px] text-primary placeholder:text-muted focus:outline-none"
              />
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted shrink-0" />}
            </div>

            {/* Inline Permission Error / Fallback Notice Banner */}
            {error && listing && (
              <div className="flex items-start gap-2 border-b border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="flex-1 break-all">{error}</span>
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
            <div className="max-h-[208px] min-h-[140px] overflow-y-auto p-1.5">
              {error && !listing ? (
                <div className="px-3 py-6 text-center space-y-2.5">
                  <div className="inline-flex items-center gap-1.5 text-[12.5px] text-rose-600 dark:text-rose-400 break-all">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                  <div>
                    <button
                      type="button"
                      onClick={() => void loadDirectory('~', showHidden)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-canvas px-2.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                    >
                      <Home className="h-3.5 w-3.5" />
                      <span>回到主目录 (~)</span>
                    </button>
                  </div>
                </div>
              ) : filteredDirs.length === 0 && !loading ? (
                <div className="px-3 py-6 text-center text-[12.5px] text-muted">
                  {filterText.trim() ? '无匹配子目录' : '当前目录下没有子文件夹'}
                </div>
              ) : (
                filteredDirs.map((dir) => {
                  const locked = dir.accessible === false;
                  return (
                    <button
                      key={dir.path}
                      type="button"
                      onClick={() => {
                        if (locked) {
                          setNotice(null);
                          setError(`无权限访问目录 "${dir.path}"`);
                          return;
                        }
                        void loadDirectory(dir.path, showHidden, { commitOnSuccess: true });
                      }}
                      title={locked ? `无权限访问 ${dir.path}` : dir.path}
                      className={`group flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors cursor-pointer ${
                        locked
                          ? 'text-muted hover:bg-rose-500/8'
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
                          <span>无权限</span>
                        </span>
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-muted opacity-0 group-hover:opacity-100 shrink-0 transition-opacity" />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Footer: Confirm Current Directory */}
            <div className="flex items-center justify-between gap-2 border-t border-hairline bg-rail/60 px-3 py-2">
              <span
                title={listing?.path ?? value}
                className="truncate font-mono-code text-[11.5px] text-secondary"
              >
                {shortenPath(listing?.path ?? value)}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (listing?.path) onChange(listing.path);
                  setOpen(false);
                }}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent px-2.5 text-[12px] font-medium hover:opacity-90 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                选择此目录
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
