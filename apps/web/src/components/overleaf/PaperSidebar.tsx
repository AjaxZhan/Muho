import React, { useMemo } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  ListTree,
  RefreshCw,
  Star,
} from 'lucide-react';
import type { MissionFileEntry } from '../../types/muho';
import { usePaperLocale } from './i18n';
import { basenameRelPath, normalizeRelPath, shouldHideBuildArtifact } from './latexUtils';
import type { PaperIncludeItem, PaperOutlineItem, PaperSidebarTab } from './types';

export interface PaperSidebarProps {
  tab: PaperSidebarTab;
  onTabChange: (tab: PaperSidebarTab) => void;
  /** Map from relative dir path ('' for root) to its loaded child entries. */
  dirEntries: Record<string, MissionFileEntry[]>;
  expandedDirs: ReadonlySet<string>;
  loadingDirs: ReadonlySet<string>;
  filesError: string | null;
  activeFile: string | null;
  rootDoc: string | null;
  dirtyFiles: ReadonlySet<string>;
  errorFiles: ReadonlySet<string>;
  showBuildArtifacts: boolean;
  onToggleBuildArtifacts: () => void;
  onRefreshFiles: () => void;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (filePath: string) => void;
  onSetRootDoc: (filePath: string) => void;
  outlineItems: readonly PaperOutlineItem[];
  includeItems: readonly PaperIncludeItem[];
  cursorLine: number;
  onSelectOutlineLine: (line: number) => void;
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'eps', 'pdf']);

function pickFileIcon(name: string): React.ReactNode {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 ? lower.slice(dot + 1) : '';
  if (ext === 'tex' || ext === 'sty' || ext === 'cls' || ext === 'bib') {
    return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted" />;
  }
  if (IMAGE_EXTS.has(ext)) {
    return <FileImage className="h-3.5 w-3.5 shrink-0 text-muted" />;
  }
  return <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />;
}

export const PaperSidebar: React.FC<PaperSidebarProps> = ({
  tab,
  onTabChange,
  dirEntries,
  expandedDirs,
  loadingDirs,
  filesError,
  activeFile,
  rootDoc,
  dirtyFiles,
  errorFiles,
  showBuildArtifacts,
  onToggleBuildArtifacts,
  onRefreshFiles,
  onToggleDir,
  onSelectFile,
  onSetRootDoc,
  outlineItems,
  includeItems,
  cursorLine,
  onSelectOutlineLine,
}) => {
  const { t } = usePaperLocale();

  // Identify the active outline section corresponding to current cursor line
  const activeOutlineId = useMemo(() => {
    let best: PaperOutlineItem | null = null;
    for (const item of outlineItems) {
      if (item.line <= cursorLine) {
        best = item;
      } else {
        break;
      }
    }
    return best?.id ?? null;
  }, [cursorLine, outlineItems]);

  const minLevel = useMemo(() => {
    if (outlineItems.length === 0) return 2;
    return Math.min(...outlineItems.map((i) => i.level));
  }, [outlineItems]);

  const renderDir = (dirPath: string, depth: number): React.ReactNode => {
    const raw = dirEntries[dirPath] ?? [];
    const filtered = raw
      .filter((entry) => showBuildArtifacts || !shouldHideBuildArtifact(entry.name, entry.type))
      .slice()
      .sort((a, b) => {
        const aIsDir = a.type === 'dir' || a.symlinkTargetKind === 'dir';
        const bIsDir = b.type === 'dir' || b.symlinkTargetKind === 'dir';
        if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });

    if (filtered.length === 0 && depth === 0) {
      if (loadingDirs.has('')) {
        return (
          <div className="px-3 py-6 text-center text-[12px] text-muted">
            {t('加载文件中…')}
          </div>
        );
      }
      return (
        <div className="px-3 py-6 text-center text-[12px] text-muted">{t('目录为空')}</div>
      );
    }

    return filtered.map((entry) => {
      const normPath = normalizeRelPath(entry.path);
      const isDir = entry.type === 'dir' || entry.symlinkTargetKind === 'dir';
      const isExpanded = isDir && expandedDirs.has(normPath);
      const isSelected = !isDir && activeFile === normPath;
      const isDirty = !isDir && dirtyFiles.has(normPath);
      const hasError = !isDir && errorFiles.has(normPath);
      const isRootTex = !isDir && rootDoc === normPath;
      const isTex = !isDir && entry.name.toLowerCase().endsWith('.tex');
      const padLeft = 10 + depth * 13;

      if (isDir) {
        return (
          <div key={normPath}>
            <button
              type="button"
              onClick={() => onToggleDir(normPath)}
              style={{ paddingLeft: `${padLeft}px` }}
              className="group flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-secondary transition-colors hover:bg-elevated/80 hover:text-primary"
            >
              {isExpanded ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-muted" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-muted" />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            </button>
            {isExpanded && (
              <div>
                {loadingDirs.has(normPath) && !dirEntries[normPath] ? (
                  <div
                    style={{ paddingLeft: `${padLeft + 18}px` }}
                    className="py-1 text-[11.5px] text-muted"
                  >
                    {t('加载文件中…')}
                  </div>
                ) : (
                  renderDir(normPath, depth + 1)
                )}
              </div>
            )}
          </div>
        );
      }

      return (
        <div
          key={normPath}
          className={`group flex h-7 items-center rounded-md pr-1.5 transition-colors ${
            isSelected
              ? 'bg-elevated font-medium text-primary'
              : 'text-secondary hover:bg-elevated/70 hover:text-primary'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelectFile(normPath)}
            style={{ paddingLeft: `${padLeft + 14}px` }}
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px]"
          >
            {pickFileIcon(entry.name)}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {isRootTex && (
              <span
                className="rounded px-1 py-0.5 text-[9.5px] font-medium text-muted bg-subtle/60"
                title={t('主文档')}
              >
                {t('主文档')}
              </span>
            )}
            {isTex && !isRootTex && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSetRootDoc(normPath);
                }}
                title={t('设为编译主文档')}
                aria-label={t('设为编译主文档')}
                className="hidden h-5 w-5 items-center justify-center rounded text-muted hover:bg-subtle hover:text-primary group-hover:inline-flex"
              >
                <Star className="h-3 w-3" />
              </button>
            )}
            {hasError && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-rose-500"
                aria-label={t('编译诊断')}
              />
            )}
            {isDirty && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-amber-500"
                title={t('有未保存修改')}
                aria-label={t('有未保存修改')}
              />
            )}
          </div>
        </div>
      );
    });
  };

  return (
    <aside
      aria-label={t('文件与大纲')}
      className="flex h-full min-h-0 w-full flex-col border-r border-hairline bg-rail/60 select-none"
    >
      {/* Compact segmented switcher */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-hairline px-2">
        <div className="inline-flex rounded-lg bg-elevated/80 p-0.5">
          <button
            type="button"
            onClick={() => onTabChange('files')}
            className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors ${
              tab === 'files'
                ? 'bg-canvas text-primary shadow-xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <Folder className="h-3 w-3" />
            <span>{t('文件')}</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('outline')}
            className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors ${
              tab === 'outline'
                ? 'bg-canvas text-primary shadow-xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <ListTree className="h-3 w-3" />
            <span>{t('大纲')}</span>
          </button>
        </div>

        {tab === 'files' && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onToggleBuildArtifacts}
              title={showBuildArtifacts ? t('隐藏构建产物') : t('显示构建产物')}
              aria-label={showBuildArtifacts ? t('隐藏构建产物') : t('显示构建产物')}
              className="muho-paper-icon-btn h-6 w-6"
            >
              {showBuildArtifacts ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onRefreshFiles}
              title={t('刷新文件列表')}
              aria-label={t('刷新文件列表')}
              className="muho-paper-icon-btn h-6 w-6"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {tab === 'files' ? (
          filesError ? (
            <div className="space-y-2 px-2.5 py-4 text-center">
              <p className="text-[12px] text-secondary">{t('无法加载文件列表')}</p>
              <p className="break-words text-[11px] text-muted">{filesError}</p>
              <button
                type="button"
                onClick={onRefreshFiles}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-canvas px-2 text-[11.5px] text-primary hover:bg-elevated"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{t('重试')}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-0.5">{renderDir('', 0)}</div>
          )
        ) : (
          <div className="space-y-3">
            {activeFile && (
              <div className="flex items-center gap-1.5 px-2 text-[11.5px] font-medium text-primary">
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted" />
                <span className="truncate">{basenameRelPath(activeFile)}</span>
              </div>
            )}

            {outlineItems.length > 0 ? (
              <nav className="space-y-0.5" aria-label={t('大纲')}>
                {outlineItems.map((item) => {
                  const indent = Math.max(0, item.level - minLevel) * 12;
                  const isActive = item.id === activeOutlineId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectOutlineLine(item.line)}
                      style={{ paddingLeft: `${12 + indent}px` }}
                      title={`${item.title} (L${item.line})`}
                      className={`flex w-full items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-left text-[12.5px] transition-colors ${
                        isActive
                          ? 'bg-elevated font-medium text-primary'
                          : 'text-secondary hover:bg-elevated/70 hover:text-primary'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      <span className="shrink-0 font-mono-code text-[10.5px] text-muted">
                        {item.line}
                      </span>
                    </button>
                  );
                })}
              </nav>
            ) : (
              <div className="space-y-1 px-2.5 py-5 text-center">
                <p className="text-[12px] text-secondary">{t('当前文件暂无章节大纲')}</p>
                <p className="text-[11px] text-muted">
                  {t('支持 \\section / \\subsection 等 LaTeX 标题')}
                </p>
              </div>
            )}

            {includeItems.length > 0 && (
              <div className="space-y-1 border-t border-hairline pt-2.5">
                <div className="px-2 text-[11px] font-medium text-muted">
                  {t('引用的子文件')}
                </div>
                {includeItems.map((inc) => (
                  <button
                    key={inc.resolvedPath}
                    type="button"
                    onClick={() => onSelectFile(inc.resolvedPath)}
                    className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12px] text-secondary transition-colors hover:bg-elevated/80 hover:text-primary"
                  >
                    <Link2 className="h-3 w-3 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate">{inc.resolvedPath}</span>
                    <span className="shrink-0 font-mono-code text-[10.5px] text-muted">
                      L{inc.line}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
