import { tr } from '../i18n';
import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Target,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { GlossaryDefaults, GlossaryItem } from '../types/muho';
import { formatGlossaryModifierLabel } from './XtermCanvas';

export type GlossaryDrawerTab = 'basket' | 'library';

interface GlossaryDrawerProps {
  visible: boolean;
  missionId: string | null;
  missionName?: string;
  items: GlossaryItem[];
  defaults: GlossaryDefaults;
  explaining: boolean;
  activeTab: GlossaryDrawerTab;
  onChangeTab: (tab: GlossaryDrawerTab) => void;
  onAddManualTerm: (payload: {
    term: string;
    missionId: string | null;
    userNote?: string;
    status: 'queued' | 'done';
    summary?: string;
    contextMeaning?: string;
    example?: string;
    tags?: string[];
  }) => Promise<void>;
  onUpdateItem: (
    itemId: string,
    patch: {
      term?: string;
      mission_id?: string | null;
      user_note?: string;
      summary?: string;
      context_meaning?: string;
      example?: string;
      tags?: string[];
      aliases?: string[];
      status?: 'queued' | 'explaining' | 'done' | 'error';
      user_edited?: boolean;
    },
  ) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
  onClearBasket: () => Promise<void>;
  onExplainBatch: (itemIds?: string[]) => Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}

function parseCommaList(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const GlossaryDrawer: React.FC<GlossaryDrawerProps> = ({
  visible,
  missionId,
  missionName,
  items,
  defaults,
  explaining,
  activeTab,
  onChangeTab,
  onAddManualTerm,
  onUpdateItem,
  onDeleteItem,
  onClearBasket,
  onExplainBatch,
  onOpenSettings,
  onClose,
}) => {
  const [quickTerm, setQuickTerm] = useState('');
  const [quickNote, setQuickNote] = useState('');
  const [addingQuick, setAddingQuick] = useState(false);

  // Library filters & inline manual creation
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'mission' | 'global'>('all');
  const [showManualCreate, setShowManualCreate] = useState(false);
  const [manualTerm, setManualTerm] = useState('');
  const [manualScope, setManualScope] = useState<'mission' | 'global'>(
    missionId ? defaults.default_scope : 'global',
  );
  const [manualSummary, setManualSummary] = useState('');
  const [manualMeaning, setManualMeaning] = useState('');
  const [manualExample, setManualExample] = useState('');
  const [manualTags, setManualTags] = useState('');
  const [savingManual, setSavingManual] = useState(false);

  // Expandable context & inline revision state
  const [expandedContextIds, setExpandedContextIds] = useState<Set<string>>(() => new Set());
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState('');

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editTerm, setEditTerm] = useState('');
  const [editScope, setEditScope] = useState<'mission' | 'global'>('mission');
  const [editSummary, setEditSummary] = useState('');
  const [editMeaning, setEditMeaning] = useState('');
  const [editExample, setEditExample] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editAliases, setEditAliases] = useState('');
  const [editNote, setEditNote] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const basketItems = useMemo(
    () => items.filter((item) => item.status !== 'done'),
    [items],
  );

  const doneItems = useMemo(
    () => items.filter((item) => item.status === 'done'),
    [items],
  );

  const doneByNormalized = useMemo(() => {
    const map = new Map<string, GlossaryItem>();
    for (const item of doneItems) {
      const prev = map.get(item.normalized_term);
      if (!prev || (missionId && item.mission_id === missionId && prev.mission_id !== missionId)) {
        map.set(item.normalized_term, item);
      }
    }
    return map;
  }, [doneItems, missionId]);

  const filteredLibrary = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return doneItems.filter((item) => {
      if (scopeFilter === 'mission' && item.mission_id !== missionId) return false;
      if (scopeFilter === 'global' && item.mission_id !== null) return false;
      if (!q) return true;
      return (
        item.normalized_term.includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.context_meaning.toLowerCase().includes(q) ||
        item.example.toLowerCase().includes(q) ||
        item.user_note.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q)) ||
        item.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [doneItems, scopeFilter, missionId, searchQuery]);

  if (!visible) return null;

  const toggleContext = (id: string) => {
    setExpandedContextIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startEditItem = (item: GlossaryItem) => {
    setEditingItemId(item.id);
    setEditTerm(item.term);
    setEditScope(item.mission_id ? 'mission' : 'global');
    setEditSummary(item.summary);
    setEditMeaning(item.context_meaning);
    setEditExample(item.example);
    setEditTags(item.tags.join(', '));
    setEditAliases(item.aliases.join(', '));
    setEditNote(item.user_note);
  };

  const handleSaveEdit = async () => {
    if (!editingItemId || !editTerm.trim()) return;
    setSavingEdit(true);
    try {
      await onUpdateItem(editingItemId, {
        term: editTerm.trim(),
        mission_id: editScope === 'mission' ? missionId : null,
        summary: editSummary.trim(),
        context_meaning: editMeaning.trim(),
        example: editExample.trim(),
        tags: parseCommaList(editTags),
        aliases: parseCommaList(editAliases),
        user_note: editNote.trim(),
        user_edited: true,
      });
      setEditingItemId(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const term = quickTerm.trim();
    if (!term || addingQuick) return;
    setAddingQuick(true);
    try {
      await onAddManualTerm({
        term,
        missionId: defaults.default_scope === 'mission' ? missionId : null,
        userNote: quickNote.trim() || undefined,
        status: 'queued',
      });
      setQuickTerm('');
      setQuickNote('');
    } finally {
      setAddingQuick(false);
    }
  };

  const handleManualCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTerm.trim() || !manualSummary.trim() || savingManual) return;
    setSavingManual(true);
    try {
      await onAddManualTerm({
        term: manualTerm.trim(),
        missionId: manualScope === 'mission' ? missionId : null,
        status: 'done',
        summary: manualSummary.trim(),
        contextMeaning: manualMeaning.trim(),
        example: manualExample.trim(),
        tags: parseCommaList(manualTags),
      });
      setManualTerm('');
      setManualSummary('');
      setManualMeaning('');
      setManualExample('');
      setManualTags('');
      setShowManualCreate(false);
    } finally {
      setSavingManual(false);
    }
  };

  const queuedExplainableCount = basketItems.filter(
    (i) => i.status === 'queued' || i.status === 'error',
  ).length;

  const triggerLabel = formatGlossaryModifierLabel(defaults.trigger_modifier);

  return (
    <div className="muho-glossary flex h-full w-full flex-col bg-surface text-primary">
      {/* Header */}
      <div className="muho-toolbar glossary-header flex h-12 shrink-0 items-center justify-between gap-2 border-b border-hairline px-4">
        <div className="flex items-center gap-2 min-w-0">
          <BookMarked className="h-4 w-4 text-amber-500 shrink-0" />
          <span className="text-[13px] font-semibold truncate">{tr('术语清单与词库')}</span>
          {missionId && (
            <span
              title={missionName ?? missionId}
              className="hidden sm:inline-flex items-center rounded-md bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-secondary truncate max-w-[110px]"
            >
              {missionId}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpenSettings}
            title={tr('配置术语解释 Harness、模型与划词快捷键')}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="font-mono-code text-[10px] max-w-[110px] truncate">
              {defaults.client}
              {defaults.model ? `/${defaults.model}` : ''}
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            title={tr('关闭术语抽屉 (⌘⇧L)')}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Segmented Tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-hairline bg-elevated/35 px-4 py-2">
        <div className="toolbar-tabs inline-flex rounded-lg border border-hairline bg-surface p-0.5 text-[12px]">
          <button
            type="button"
            aria-pressed={activeTab === 'basket'}
            onClick={() => onChangeTab('basket')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
              activeTab === 'basket'
                ? 'bg-elevated text-primary shadow-xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <span>{tr('待解释')}</span>
            <span
              className={`toolbar-count rounded-full px-1.5 py-0.2 text-[10px] font-mono-code ${
                basketItems.length > 0
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-elevated text-muted'
              }`}
            >
              {basketItems.length}
            </span>
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'library'}
            onClick={() => onChangeTab('library')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
              activeTab === 'library'
                ? 'bg-elevated text-primary shadow-xs'
                : 'text-secondary hover:text-primary'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>{tr('词库')}</span>
            <span className="rounded-full bg-elevated px-1.5 py-0.2 text-[10px] font-mono-code text-secondary">
              {doneItems.length}
            </span>
          </button>
        </div>
        <span className="text-[11px] text-muted truncate" title={tr('在终端里按住修饰键拖选文字即可自动入篮')}>
          {tr('终端按住')} <kbd className="rounded border border-hairline bg-surface px-1 font-mono-code text-[10px] text-primary">{triggerLabel}</kbd> {tr('拖选入篮')}
        </span>
      </div>

      {/* TAB 1: BASKET */}
      {activeTab === 'basket' && (
        <>
          {/* Quick add bar */}
          <form onSubmit={handleQuickAdd} className="border-b border-hairline px-4 py-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={quickTerm}
                onChange={(e) => setQuickTerm(e.target.value)}
                placeholder={tr('手动添加术语（如 CSWSH、WAL、worktree）…')}
                className="flex-1 min-w-0 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
              />
              <button
                type="submit"
                disabled={!quickTerm.trim() || addingQuick}
                className="inline-flex h-[30px] items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-[12px] font-medium text-primary hover:bg-hairline disabled:opacity-45 cursor-pointer shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {tr('入篮')}
              </button>
            </div>
            {quickTerm.trim().length > 0 && (
              <input
                type="text"
                value={quickNote}
                onChange={(e) => setQuickNote(e.target.value)}
                placeholder={tr('可选：补充想问的侧重点（回车直接入篮）')}
                className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1 text-[11px] text-secondary placeholder:text-muted focus:border-strong focus:outline-none"
              />
            )}
          </form>

          {/* Basket list */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2.5">
            {basketItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-hairline bg-elevated/25 px-4 py-8 text-center space-y-2">
                <BookMarked className="mx-auto h-7 w-7 text-muted/70" />
                <div className="text-[13px] font-medium text-primary">{tr('待解释清单为空')}</div>
                <p className="text-[12px] text-secondary leading-relaxed">
                  {tr('在任意 Muho 终端中按住')}{' '}
                  <kbd className="rounded border border-hairline bg-surface px-1.5 py-0.5 font-mono-code text-[11px] text-primary">
                    {triggerLabel}
                  </kbd>{' '}
                  {tr('鼠标拖选术语（或选中后按')} <kbd className="rounded border border-hairline bg-surface px-1 font-mono-code text-[11px]">⌘E</kbd>{tr('），系统会自动截取前后')} {defaults.context_lines} {tr('行终端上下文并加入这里。')}
                </p>
              </div>
            ) : (
              basketItems.map((item) => {
                const existing = doneByNormalized.get(item.normalized_term);
                const isCtxOpen = expandedContextIds.has(item.id);
                const isExplainingItem = item.status === 'explaining';
                const isError = item.status === 'error';
                const isEditingNote = editingNoteId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border bg-canvas/70 p-3 space-y-2 transition-colors ${
                      isError
                        ? 'border-rose-500/40'
                        : isExplainingItem
                          ? 'border-amber-500/40'
                          : 'border-hairline'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-code text-[13px] font-semibold text-primary break-all">
                            {item.term}
                          </span>
                          {item.source_node_id && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-secondary">
                              <Terminal className="h-2.5 w-2.5" />
                              {item.source_node_id}
                            </span>
                          )}
                          {isExplainingItem && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              {tr('解释中')}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={explaining || isExplainingItem}
                          onClick={() => void onExplainBatch([item.id])}
                          title={tr('单独立即解释这一条')}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-surface px-1.5 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-45 cursor-pointer"
                        >
                          <Sparkles className="h-3 w-3 text-amber-500" />
                          {tr('解释')}
                        </button>
                        <button
                          type="button"
                          disabled={isExplainingItem}
                          onClick={() => void onDeleteItem(item.id)}
                          title={tr('移出清单')}
                          className="rounded-md p-1 text-muted hover:bg-elevated hover:text-rose-500 disabled:opacity-45 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Cached library hit preview (0 latency) */}
                    {existing && (
                      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-2.5 py-1.5 text-[11px] space-y-0.5">
                        <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-300 font-medium">
                          <span>{tr('词库已有记录（可按当前语境重解）')}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQuery(existing.term);
                              onChangeTab('library');
                            }}
                            className="underline hover:opacity-80 cursor-pointer"
                          >
                            {tr('去查看')}
                          </button>
                        </div>
                        <p className="text-secondary line-clamp-2">{existing.summary}</p>
                      </div>
                    )}

                    {/* Error message */}
                    {isError && item.error_message && (
                      <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/8 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span className="break-words">{item.error_message}</span>
                      </div>
                    )}

                    {/* Optional user note / focus question */}
                    {isEditingNote ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          autoFocus
                          value={editingNoteDraft}
                          onChange={(e) => setEditingNoteDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              void onUpdateItem(item.id, { user_note: editingNoteDraft }).then(() =>
                                setEditingNoteId(null),
                              );
                            } else if (e.key === 'Escape') {
                              setEditingNoteId(null);
                            }
                          }}
                          placeholder={tr('补充提问侧重点…')}
                          className="flex-1 rounded-md border border-strong bg-surface px-2 py-1 text-[11px] text-primary focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void onUpdateItem(item.id, { user_note: editingNoteDraft }).then(() =>
                              setEditingNoteId(null),
                            )
                          }
                          className="rounded-md bg-elevated px-2 py-1 text-[11px] font-medium text-primary hover:bg-hairline cursor-pointer"
                        >
                          {tr('保存')}
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        {item.user_note ? (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(item.id);
                              setEditingNoteDraft(item.user_note);
                            }}
                            className="text-left text-secondary hover:text-primary truncate cursor-pointer"
                          >
                            {tr('备注：')}{item.user_note}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(item.id);
                              setEditingNoteDraft('');
                            }}
                            className="text-muted hover:text-secondary cursor-pointer"
                          >
                            {tr('+ 补充提问说明')}
                          </button>
                        )}
                        {item.context_snippet && (
                          <button
                            type="button"
                            onClick={() => toggleContext(item.id)}
                            className="inline-flex items-center gap-0.5 text-muted hover:text-primary shrink-0 cursor-pointer"
                          >
                            {isCtxOpen ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                            {tr('上下文切片')}
                          </button>
                        )}
                      </div>
                    )}

                    {isCtxOpen && item.context_snippet && (
                      <pre className="max-h-36 overflow-auto rounded-lg border border-hairline bg-surface px-2.5 py-2 font-mono-code text-[10.5px] leading-relaxed text-secondary whitespace-pre-wrap break-all">
                        {item.context_snippet}
                      </pre>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Basket Footer */}
          <div className="shrink-0 border-t border-hairline bg-elevated/35 px-4 py-3 space-y-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={explaining || queuedExplainableCount === 0}
                onClick={() => void onExplainBatch()}
                className="toolbar-primary flex-1 inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 text-[12.5px] font-semibold text-zinc-950 shadow-xs hover:bg-amber-400 disabled:opacity-45 cursor-pointer"
              >
                {explaining ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {tr('只读批处理解释中…')}
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    {tr('批量解释全部 (')}{queuedExplainableCount})
                  </>
                )}
              </button>
              {basketItems.length > 0 && (
                <button
                  type="button"
                  disabled={explaining}
                  onClick={() => void onClearBasket()}
                  title={tr('清空待解释清单')}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-hairline bg-surface px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-45 cursor-pointer"
                >
                  {tr('清空')}
                </button>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] text-muted">
              <span>
                {tr('单轮只读 ·')} {defaults.client}
                {defaults.model ? ` / ${defaults.model}` : ''}
                {defaults.effort ? ` (${defaults.effort})` : ''}
              </span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-secondary hover:text-primary underline cursor-pointer"
              >
                {tr('切换模型')}
              </button>
            </div>
          </div>
        </>
      )}

      {/* TAB 2: LIBRARY */}
      {activeTab === 'library' && (
        <>
          {/* Search & Scope Filter */}
          <div className="border-b border-hairline px-4 py-2.5 space-y-2">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('检索术语、别名、释义或标签…')}
                  className="w-full rounded-lg border border-hairline bg-canvas pl-8 pr-7 py-1.5 text-[12px] text-primary placeholder:text-muted focus:border-strong focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowManualCreate((v) => !v)}
                className="inline-flex h-[30px] items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated cursor-pointer shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {tr('收录')}
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="inline-flex items-center gap-1">
                {(['all', 'mission', 'global'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={s === 'mission' && !missionId}
                    onClick={() => setScopeFilter(s)}
                    className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer disabled:opacity-40 ${
                      scopeFilter === s
                        ? 'bg-elevated font-medium text-primary'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {s === 'all' ? tr('全部') : s === 'mission' ? tr('当前 Mission') : tr('全局词库')}
                  </button>
                ))}
              </div>
              <span className="text-muted font-mono-code">{tr('共')} {filteredLibrary.length} {tr('条')}</span>
            </div>

            {/* Inline manual library entry form */}
            {showManualCreate && (
              <form
                onSubmit={handleManualCreate}
                className="rounded-xl border border-strong bg-canvas p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-[11.5px] font-semibold">
                  <span>{tr('手动收录术语')}</span>
                  <div className="inline-flex rounded-md border border-hairline bg-surface p-0.5 text-[10.5px]">
                    {missionId && (
                      <button
                        type="button"
                        onClick={() => setManualScope('mission')}
                        className={`rounded px-1.5 py-0.5 cursor-pointer ${
                          manualScope === 'mission' ? 'bg-elevated text-primary font-medium' : 'text-secondary'
                        }`}
                      >
                        {tr('当前 Mission')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setManualScope('global')}
                      className={`rounded px-1.5 py-0.5 cursor-pointer ${
                        manualScope === 'global' ? 'bg-elevated text-primary font-medium' : 'text-secondary'
                      }`}
                    >
                      {tr('全局')}
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  required
                  value={manualTerm}
                  onChange={(e) => setManualTerm(e.target.value)}
                  placeholder={tr('术语名称（必填）')}
                  className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none"
                />
                <textarea
                  required
                  rows={2}
                  value={manualSummary}
                  onChange={(e) => setManualSummary(e.target.value)}
                  placeholder={tr('一句话白话直觉（必填）')}
                  className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none resize-none"
                />
                <textarea
                  rows={2}
                  value={manualMeaning}
                  onChange={(e) => setManualMeaning(e.target.value)}
                  placeholder={tr('在项目/语境中的具体含义（可选）')}
                  className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none resize-none"
                />
                <input
                  type="text"
                  value={manualExample}
                  onChange={(e) => setManualExample(e.target.value)}
                  placeholder={tr('类比或简短示例（可选）')}
                  className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none"
                />
                <input
                  type="text"
                  value={manualTags}
                  onChange={(e) => setManualTags(e.target.value)}
                  placeholder={tr('标签，逗号分隔（如 rust, network）')}
                  className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[11.5px] text-primary focus:border-strong focus:outline-none"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowManualCreate(false)}
                    className="rounded-lg border border-hairline px-2.5 py-1 text-[11.5px] text-secondary hover:bg-elevated cursor-pointer"
                  >
                    {tr('取消')}
                  </button>
                  <button
                    type="submit"
                    disabled={savingManual || !manualTerm.trim() || !manualSummary.trim()}
                    className="toolbar-primary rounded-lg bg-amber-500 px-3 py-1 text-[11.5px] font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-45 cursor-pointer"
                  >
                    {tr('保存词条')}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Glossary cards */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
            {filteredLibrary.length === 0 ? (
              <div className="rounded-xl border border-dashed border-hairline bg-elevated/25 px-4 py-8 text-center space-y-2">
                <BookOpen className="mx-auto h-7 w-7 text-muted/70" />
                <div className="text-[13px] font-medium text-primary">
                  {searchQuery ? tr('未匹配到相关术语') : tr('词库尚无已收录词条')}
                </div>
                <p className="text-[12px] text-secondary">
                  {tr('在终端划词收集后批量解释，结果会自动沉淀到这里，支持随时修订并供同 Mission Agent 检索。')}
                </p>
              </div>
            ) : (
              filteredLibrary.map((item) => {
                const isEditing = editingItemId === item.id;
                const isCtxOpen = expandedContextIds.has(item.id);

                if (isEditing) {
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-amber-500/45 bg-canvas p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11.5px] font-semibold text-amber-600 dark:text-amber-400">
                          {tr('修订术语词条')}
                        </span>
                        <div className="inline-flex rounded-md border border-hairline bg-surface p-0.5 text-[10.5px]">
                          {missionId && (
                            <button
                              type="button"
                              onClick={() => setEditScope('mission')}
                              className={`rounded px-1.5 py-0.5 cursor-pointer ${
                                editScope === 'mission'
                                  ? 'bg-elevated text-primary font-medium'
                                  : 'text-secondary'
                              }`}
                            >
                              {tr('当前 Mission')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setEditScope('global')}
                            className={`rounded px-1.5 py-0.5 cursor-pointer ${
                              editScope === 'global'
                                ? 'bg-elevated text-primary font-medium'
                                : 'text-secondary'
                            }`}
                          >
                            {tr('全局词库')}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[10.5px] font-medium text-secondary">{tr('术语')}</label>
                        <input
                          type="text"
                          value={editTerm}
                          onChange={(e) => setEditTerm(e.target.value)}
                          className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 font-mono-code text-[12px] text-primary focus:border-strong focus:outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-[10.5px] font-medium text-secondary">
                          {tr('一句话白话直觉')}
                        </label>
                        <textarea
                          rows={2}
                          value={editSummary}
                          onChange={(e) => setEditSummary(e.target.value)}
                          className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none resize-y"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-[10.5px] font-medium text-secondary">
                          {tr('项目/上下文含义')}
                        </label>
                        <textarea
                          rows={2}
                          value={editMeaning}
                          onChange={(e) => setEditMeaning(e.target.value)}
                          className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none resize-y"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-[10.5px] font-medium text-secondary">
                          {tr('类比 / 示例')}
                        </label>
                        <textarea
                          rows={2}
                          value={editExample}
                          onChange={(e) => setEditExample(e.target.value)}
                          className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary focus:border-strong focus:outline-none resize-y"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="block text-[10.5px] font-medium text-secondary">
                            {tr('标签（逗号分隔）')}
                          </label>
                          <input
                            type="text"
                            value={editTags}
                            onChange={(e) => setEditTags(e.target.value)}
                            className="w-full rounded-lg border border-hairline bg-surface px-2 py-1 text-[11.5px] text-primary focus:border-strong focus:outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-[10.5px] font-medium text-secondary">
                            {tr('别名/缩写')}
                          </label>
                          <input
                            type="text"
                            value={editAliases}
                            onChange={(e) => setEditAliases(e.target.value)}
                            className="w-full rounded-lg border border-hairline bg-surface px-2 py-1 text-[11.5px] text-primary focus:border-strong focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[10.5px] font-medium text-secondary">{tr('个人备注')}</label>
                        <input
                          type="text"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1 text-[11.5px] text-primary focus:border-strong focus:outline-none"
                        />
                      </div>

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditingItemId(null)}
                          className="rounded-lg border border-hairline px-2.5 py-1 text-[11.5px] text-secondary hover:bg-elevated cursor-pointer"
                        >
                          {tr('取消')}
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit || !editTerm.trim()}
                          onClick={() => void handleSaveEdit()}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1 text-[11.5px] font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-45 cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {tr('保存修订')}
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-hairline bg-canvas/70 p-3.5 space-y-2.5 hover:border-strong transition-colors"
                  >
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-code text-[13.5px] font-semibold text-primary break-all">
                            {item.term}
                          </span>
                          {item.mission_id ? (
                            <span className="inline-flex items-center gap-0.5 rounded bg-blue-500/12 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                              <Target className="h-2.5 w-2.5" />
                              Mission
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300">
                              <Globe className="h-2.5 w-2.5" />
                              {tr('全局')}
                            </span>
                          )}
                          {item.user_edited && (
                            <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                              {tr('已修订')}
                            </span>
                          )}
                        </div>
                        {item.aliases.length > 0 && (
                          <div className="text-[11px] text-muted">
                            {tr('别称：')}{item.aliases.join(' · ')}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditItem(item)}
                          title={tr('修订词条内容或作用域')}
                          className="rounded-md p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={explaining}
                          onClick={() => void onExplainBatch([item.id])}
                          title={tr('用当前配置的解释模型重新生成')}
                          className="rounded-md p-1.5 text-secondary hover:bg-elevated hover:text-amber-500 disabled:opacity-45 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteItem(item.id)}
                          title={tr('删除词条')}
                          className="rounded-md p-1.5 text-secondary hover:bg-elevated hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Structured explanation body */}
                    <div className="space-y-2 text-[12px] leading-relaxed">
                      {item.summary && (
                        <div>
                          <div className="text-[10.5px] font-semibold uppercase tracking-wide text-muted mb-0.5">
                            {tr('白话直觉')}
                          </div>
                          <p className="text-primary">{item.summary}</p>
                        </div>
                      )}
                      {item.context_meaning && (
                        <div>
                          <div className="text-[10.5px] font-semibold uppercase tracking-wide text-muted mb-0.5">
                            {tr('语境含义')}
                          </div>
                          <p className="text-secondary">{item.context_meaning}</p>
                        </div>
                      )}
                      {item.example && (
                        <div className="rounded-lg border border-hairline bg-surface px-2.5 py-2">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-muted mb-0.5">
                            {tr('类比 / 示例')}
                          </div>
                          <p className="text-[11.5px] text-secondary whitespace-pre-wrap">{item.example}</p>
                        </div>
                      )}
                      {item.user_note && (
                        <div className="text-[11.5px] text-amber-700 dark:text-amber-300">
                          {tr('备注：')}{item.user_note}
                        </div>
                      )}
                    </div>

                    {/* Tags + footer metadata */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-hairline/70 text-[10.5px] text-muted">
                      <div className="flex flex-wrap items-center gap-1">
                        {item.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-secondary"
                          >
                            #{tag}
                          </span>
                        ))}
                        {item.explained_by_client && (
                          <span className="font-mono-code">
                            {item.explained_by_client}
                            {item.explained_by_model ? `/${item.explained_by_model}` : ''}
                          </span>
                        )}
                      </div>
                      {item.context_snippet && (
                        <button
                          type="button"
                          onClick={() => toggleContext(item.id)}
                          className="inline-flex items-center gap-0.5 hover:text-primary cursor-pointer"
                        >
                          {isCtxOpen ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                          {tr('原终端上下文')}
                        </button>
                      )}
                    </div>

                    {isCtxOpen && item.context_snippet && (
                      <pre className="max-h-36 overflow-auto rounded-lg border border-hairline bg-surface px-2.5 py-2 font-mono-code text-[10.5px] leading-relaxed text-secondary whitespace-pre-wrap break-all">
                        {item.context_snippet}
                      </pre>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Agent Retrieval Hint Footer */}
          <div className="shrink-0 border-t border-hairline bg-elevated/35 px-4 py-2 text-[11px] text-secondary">
            {tr('同 Mission 下的 Agent 可通过')}{' '}
            <code className="rounded bg-surface px-1 py-0.5 font-mono-code text-[10.5px] text-primary">
              muho glossary search
            </code>{' '}
            {tr('或')}{' '}
            <code className="rounded bg-surface px-1 py-0.5 font-mono-code text-[10.5px] text-primary">
              shared/glossary.md
            </code>{' '}
            {tr('实时检索此词库。')}
          </div>
        </>
      )}
    </div>
  );
};
