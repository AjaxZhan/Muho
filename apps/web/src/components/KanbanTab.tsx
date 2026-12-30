import { tr, getLocale } from '../i18n';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Kanban,
  Table2,
  GitFork,
  Plus,
  Columns3,
  ExternalLink,
  X,
  ArrowRight,
  FileCode2,
  Trash2,
  SlidersHorizontal,
  Play,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import {
  CardAcceptanceType,
  CardComplexity,
  KanbanCard,
  KanbanField,
  KanbanStatus,
  Mission,
  NodeLifecycle,
} from '../types/muho';
import {
  generateKanbanCardYaml,
  generateKanbanSchemaYaml,
  nextKanbanCardId,
  nowTimeStr,
} from '../utils/missionYaml';
import { StatusDot } from './StatusBadge';
import { Select, SelectOption } from './Select';
import { DirectoryPicker } from './DirectoryPicker';
import type { DaemonMachineInfo } from '../api/daemonClient';
import { buildMachineSelectOptions } from '../utils/machineOptions';
import { RequirementReview, requirementLabel, type UpdateRequirement } from './RequirementReview';
import { KanbanDagView } from './KanbanDagView';

interface KanbanTabProps {
  mission: Mission;
  liveMode?: boolean;
  availableMachines?: DaemonMachineInfo[];
  openTask?: { cardId: string } | null;
  onTaskOpened?: (value: null) => void;
  onUpdateRequirement?: UpdateRequirement;
  onUpdateCard: (cardId: string, patch: Partial<KanbanCard>) => void;
  onCreateCard: (card: KanbanCard) => void;
  onDeleteCard?: (cardId: string) => void;
  onAddField: (field: KanbanField) => void;
  onJumpToNode: (nodeId: string) => void;
  onEditMission?: () => void;
  onTickScheduler?: () => void;
}

const COLUMNS: { id: KanbanStatus; label: string; dotClass: string }[] = [
  { id: 'backlog', label: 'Backlog', dotClass: 'bg-zinc-500' },
  { id: 'todo', label: 'Todo', dotClass: 'bg-zinc-400' },
  { id: 'running', label: 'Running', dotClass: 'bg-sky-500' },
  { id: 'review', label: 'Review', dotClass: 'bg-amber-500' },
  { id: 'done', label: 'Done', dotClass: 'bg-emerald-500' },
];

const PRIORITY_DOT: Record<'P0' | 'P1' | 'P2', string> = {
  P0: 'bg-rose-500',
  P1: 'bg-amber-500',
  P2: 'bg-zinc-400',
};

const ACCEPTANCE_LABELS: Record<CardAcceptanceType, string> = {
  get dispatcher_quick() { return tr('快速验收'); },
  get review_agent() { return tr('Review Agent 验收'); },
  get ask_human() { return tr('人工验收'); },
};

const COMPLEXITY_LABELS: Record<CardComplexity, string> = {
  get low() { return tr('低'); },
  get medium() { return tr('中'); },
  get high() { return tr('高'); },
};

const LIFECYCLE_LABELS: Record<NodeLifecycle, string> = {
  get ephemeral() { return tr('用完归档'); },
  get normal() { return tr('常驻节点'); },
};

export const KanbanTab: React.FC<KanbanTabProps> = ({
  mission,
  liveMode = false,
  availableMachines = [],
  openTask,
  onTaskOpened,
  onUpdateRequirement,
  onUpdateCard,
  onCreateCard,
  onDeleteCard,
  onAddField,
  onJumpToNode,
  onEditMission,
  onTickScheduler,
}) => {
  const [viewMode, setViewMode] = useState<'board' | 'table' | 'dag'>('board');
  const [priorityFilter, setPriorityFilter] = useState<string>('ALL');
  const [nodeFilter, setNodeFilter] = useState<string>('ALL');
  const [reviewerFilter, setReviewerFilter] = useState<string>('ALL');

  const [showNewCard, setShowNewCard] = useState(false);
  const [showNewField, setShowNewField] = useState(false);
  const [showSchemaDrawer, setShowSchemaDrawer] = useState(false);
  const [inspectCardId, setInspectCardId] = useState<string | null>(null);
  useEffect(() => {
    if (openTask) {
      setInspectCardId(openTask.cardId);
      onTaskOpened?.(null);
    }
  }, [openTask, onTaskOpened]);
  const [inspectorTab, setInspectorTab] = useState<'edit' | 'yaml'>('edit');
  const [showCreateAdvanced, setShowCreateAdvanced] = useState(false);
  const [showInspectorAdvanced, setShowInspectorAdvanced] = useState(false);

  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<KanbanStatus | null>(null);

  const [cardTitle, setCardTitle] = useState('');
  const [cardSummary, setCardSummary] = useState('');
  const [cardPriority, setCardPriority] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [cardStatus, setCardStatus] = useState<KanbanStatus>('backlog');
  const [cardAssignee, setCardAssignee] = useState<string>('');
  const [cardComplexity, setCardComplexity] = useState<string>('');
  const [cardTMachine, setCardTMachine] = useState<string>('');
  const [cardTWorkspace, setCardTWorkspace] = useState<string>('');
  const [cardDependsOnRaw, setCardDependsOnRaw] = useState<string>('');
  const [cardAcceptanceType, setCardAcceptanceType] =
    useState<CardAcceptanceType>('dispatcher_quick');
  const [cardAcceptanceCriteria, setCardAcceptanceCriteria] = useState<string>('');
  const [cardLifecycle, setCardLifecycle] = useState<NodeLifecycle>('ephemeral');
  const [cardCustomValues, setCardCustomValues] = useState<Record<string, string>>({});

  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldOptionsRaw, setFieldOptionsRaw] = useState('');

  const primaryDimensionField = mission.kanbanFields.find((f) => f.options && f.options.length > 0);
  const agentNodes = useMemo(
    () => [
      ...mission.nodes.filter((n) => n.agent !== null),
      ...mission.nodes.filter((n) => n.agent === null),
    ],
    [mission.nodes]
  );

  const statusOptions = useMemo<SelectOption[]>(
    () => COLUMNS.map((c) => ({ value: c.id, label: c.label, dotClass: c.dotClass })),
    []
  );
  const priorityOptions = useMemo<SelectOption[]>(
    () => [
      { value: 'P0', label: 'P0', dotClass: PRIORITY_DOT.P0 },
      { value: 'P1', label: 'P1', dotClass: PRIORITY_DOT.P1 },
      { value: 'P2', label: 'P2', dotClass: PRIORITY_DOT.P2 },
    ],
    []
  );
  const assigneeOptions = useMemo<SelectOption[]>(
    () => [
      { value: '', label: tr('未认领') },
      ...agentNodes.map((n) => ({ value: n.id, label: n.id, meta: n.hc.machine })),
    ],
    [getLocale(), agentNodes]
  );

  const inspectedCard = useMemo(
    () => (inspectCardId ? mission.kanbanCards.find((c) => c.id === inspectCardId) ?? null : null),
    [inspectCardId, mission.kanbanCards]
  );

  const schemaYaml = useMemo(() => generateKanbanSchemaYaml(mission), [mission]);

  const filteredCards = useMemo(() => {
    return mission.kanbanCards.filter((card) => {
      if (priorityFilter !== 'ALL' && card.priority !== priorityFilter) return false;
      if (nodeFilter !== 'ALL' && card.assigneeNodeId !== nodeFilter) return false;
      if (
        reviewerFilter !== 'ALL' &&
        primaryDimensionField &&
        card.customValues[primaryDimensionField.key] !== reviewerFilter
      ) {
        return false;
      }
      return true;
    });
  }, [mission.kanbanCards, priorityFilter, nodeFilter, reviewerFilter, primaryDimensionField]);

  const hasActiveFilter =
    priorityFilter !== 'ALL' || nodeFilter !== 'ALL' || reviewerFilter !== 'ALL';
  const matchedCardIds = useMemo(
    () => new Set(filteredCards.map((c) => c.id)),
    [filteredCards],
  );

  const patchCard = (card: KanbanCard, patch: Partial<KanbanCard>) => {
    onUpdateCard(card.id, {
      ...patch,
      version: card.version + 1,
      updatedAt: nowTimeStr().slice(0, 5),
    });
  };

  const handleCreateCardSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!cardTitle.trim()) return;
    const deps = cardDependsOnRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const newCard: KanbanCard = {
      id: nextKanbanCardId(mission),
      title: cardTitle.trim(),
      summary: cardSummary.trim(),
      status: cardStatus,
      priority: cardPriority,
      assigneeNodeId: cardAssignee || null,
      complexity: (cardComplexity || null) as CardComplexity | null,
      tMachine: cardTMachine.trim() || null,
      tWorkspace: cardTWorkspace.trim() || null,
      dependsOn: deps,
      acceptanceType: cardAcceptanceType,
      acceptanceCriteria: cardAcceptanceCriteria.trim() || null,
      lifecycle: cardLifecycle,
      reworkCount: 0,
      updatedAt: nowTimeStr().slice(0, 5),
      version: 1,
      customValues: { ...cardCustomValues },
    };
    onCreateCard(newCard);
    setCardTitle('');
    setCardSummary('');
    setCardAssignee('');
    setCardComplexity('');
    setCardTMachine('');
    setCardTWorkspace('');
    setCardDependsOnRaw('');
    setCardAcceptanceCriteria('');
    setCardCustomValues({});
    setShowCreateAdvanced(false);
    setShowNewCard(false);
  };

  const handleCreateFieldSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fieldLabel.trim()) return;
    const key =
      fieldLabel
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_') || `col_${Date.now()}`;
    const opts = fieldOptionsRaw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    onAddField({
      key,
      label: fieldLabel.trim(),
      options: opts.length > 0 ? opts : undefined,
    });
    setFieldLabel('');
    setFieldOptionsRaw('');
    setShowNewField(false);
  };

  const handleDropOnColumn = (targetCol: KanbanStatus) => {
    setDragOverCol(null);
    if (!draggingCardId) return;
    const card = mission.kanbanCards.find((c) => c.id === draggingCardId);
    setDraggingCardId(null);
    if (card && card.status !== targetCol) {
      patchCard(card, { status: targetCol });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* Single slim 44px toolbar */}
      <div className="kanban-toolbar shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface/60 px-4 py-2">
        <div className="flex items-center gap-2">
          <div className="toolbar-tabs inline-flex rounded-lg border border-hairline bg-elevated p-0.5 text-[11.5px]">
            <button
              aria-pressed={viewMode === 'board'}
              onClick={() => setViewMode('board')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                viewMode === 'board'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <Kanban className="h-3 w-3" />
              {tr('看板')}
            </button>
            <button
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                viewMode === 'table'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <Table2 className="h-3 w-3" />
              {tr('表格')}
            </button>
            <button
              aria-pressed={viewMode === 'dag'}
              onClick={() => setViewMode('dag')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                viewMode === 'dag'
                  ? 'bg-surface text-primary shadow-2xs'
                  : 'text-secondary hover:text-primary'
              }`}
            >
              <GitFork className="h-3 w-3" />
              {tr('依赖图')}
            </button>
          </div>

          {primaryDimensionField && (
            <Select
              size="sm"
              value={reviewerFilter}
              options={[
                { value: 'ALL', label: primaryDimensionField.label },
                ...(primaryDimensionField.options?.map((opt) => ({ value: opt, label: opt })) ?? []),
              ]}
              onChange={setReviewerFilter}
              className="min-w-[92px]"
            />
          )}

          <Select
            size="sm"
            value={priorityFilter}
            options={[{ value: 'ALL', label: tr('优先级') }, ...priorityOptions]}
            onChange={setPriorityFilter}
            className="min-w-[84px]"
          />

          <Select
            size="sm"
            mono
            value={nodeFilter}
            options={[
              { value: 'ALL', label: tr('节点') },
              ...agentNodes.map((n) => ({ value: n.id, label: n.id })),
            ]}
            onChange={setNodeFilter}
            className="min-w-[92px]"
          />
        </div>

        <div className="flex items-center gap-1.5">
          {/* Mission Scheduler & Recovery compact pill */}
          <div className="hidden lg:flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 h-7 text-[11px] text-secondary">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                mission.scheduler?.enabled ? 'bg-emerald-500' : 'bg-zinc-400'
              }`}
            />
            <span>
              {tr('调度')} {mission.scheduler?.enabled ? 'ON' : 'OFF'} {tr('· 并发')}{' '}
              {mission.schedulerStatus?.activeCount ?? 0}/
              {mission.scheduler?.max_concurrent_nodes ?? 3}
            </span>
            {mission.recovery?.auto_resume && (
              <span className="rounded bg-sky-500/12 px-1 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
                {tr('断网自愈')}
              </span>
            )}
            {onTickScheduler && mission.scheduler?.enabled && (
              <button
                type="button"
                onClick={onTickScheduler}
                title={tr('立即触发调度巡检')}
                className="ml-0.5 rounded p-0.5 text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <Play className="h-3 w-3" />
              </button>
            )}
            {onEditMission && (
              <button
                type="button"
                onClick={onEditMission}
                title={tr('配置 Mission 调度与恢复策略')}
                className="rounded p-0.5 text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <SlidersHorizontal className="h-3 w-3" />
              </button>
            )}
          </div>

          <button
            onClick={() => setShowSchemaDrawer(true)}
            title={tr('查看 shared/kanban/_schema.yaml')}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 font-mono-code text-[11px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <FileCode2 className="h-3 w-3" />
            schema
          </button>

          <button
            onClick={() => setShowNewField(true)}
            title={tr('扩展自定义字段列')}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <Columns3 className="h-3 w-3" />
            {tr('字段')}
          </button>

          <button
            onClick={() => setShowNewCard(true)}
            className="toolbar-primary inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            {tr('新建')}
          </button>
        </div>
      </div>

      {/* Main content */}
      <div className={`flex-1 min-h-0 overflow-hidden ${viewMode === 'dag' ? '' : 'p-4'}`}>
        {viewMode === 'dag' ? (
          <KanbanDagView
            mission={mission}
            allCards={mission.kanbanCards}
            matchedCardIds={matchedCardIds}
            hasActiveFilter={hasActiveFilter}
            onInspectCard={(cardId) => {
              setInspectCardId(cardId);
              setInspectorTab('edit');
            }}
            onJumpToNode={onJumpToNode}
            onUpdateCard={(cardId, patch) => {
              const card = mission.kanbanCards.find((c) => c.id === cardId);
              if (card) patchCard(card, patch);
            }}
            onOpenNewCard={() => setShowNewCard(true)}
          />
        ) : viewMode === 'board' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 h-full min-h-0">
            {COLUMNS.map((col) => {
              const cards = filteredCards.filter((c) => c.status === col.id);
              const nextCol =
                COLUMNS[COLUMNS.findIndex((x) => x.id === col.id) + 1]?.id ?? null;
              const isDropTarget = dragOverCol === col.id;

              return (
                <div
                  key={col.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverCol !== col.id) setDragOverCol(col.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverCol === col.id) setDragOverCol(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDropOnColumn(col.id);
                  }}
                  className={`flex flex-col rounded-xl border min-h-0 max-h-full transition-colors ${
                    isDropTarget
                      ? 'border-accent bg-accent-soft'
                      : 'border-hairline bg-surface/50'
                  }`}
                >
                  <div className="shrink-0 flex items-center justify-between px-3 py-2 border-b border-hairline">
                    <div className="flex items-center gap-2">
                      <span className={`h-1.5 w-1.5 rounded-full ${col.dotClass}`} />
                      <span className="text-[12px] font-semibold text-primary">
                        {col.label}
                      </span>
                    </div>
                    <span className="font-mono-code text-[10.5px] text-muted">
                      {cards.length}
                    </span>
                  </div>

                  <div className="flex-1 min-h-0 space-y-2 p-2 overflow-y-auto">
                    {cards.map((card) => {
                      const assignee = mission.nodes.find((n) => n.id === card.assigneeNodeId);
                      return (
                        <div
                          key={card.id}
                          draggable
                          onDragStart={() => setDraggingCardId(card.id)}
                          onDragEnd={() => {
                            setDraggingCardId(null);
                            setDragOverCol(null);
                          }}
                          onClick={() => {
                            setInspectCardId(card.id);
                            setInspectorTab('edit');
                          }}
                          className={`group rounded-lg border border-hairline bg-surface p-2.5 hover:border-strong transition-all space-y-2 cursor-pointer ${
                            draggingCardId === card.id ? 'opacity-45 scale-[0.98]' : ''
                          }`}
                        >
                          {/* Layer 1: ID + Priority dot + quick advance */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-mono-code text-[10.5px] text-muted">
                              <span
                                title={card.priority}
                                className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[card.priority]}`}
                              />
                              <span>{card.id}</span>
                              {card.status === 'todo' && <span>{requirementLabel(card)}</span>}
                              {primaryDimensionField &&
                                card.customValues[primaryDimensionField.key] && (
                                  <span className="rounded bg-elevated px-1 py-0.5 text-[9.5px] leading-none text-secondary">
                                    {card.customValues[primaryDimensionField.key]}
                                  </span>
                                )}
                            </div>

                            {nextCol && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  patchCard(card, { status: nextCol });
                                }}
                                title={tr('移至 {0}', nextCol)}
                                className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-muted hover:bg-elevated hover:text-primary transition-all cursor-pointer"
                              >
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            )}
                          </div>

                          {/* Layer 2: Crisp Title */}
                          <div className="text-[12.5px] font-medium leading-snug text-primary line-clamp-2">
                            {card.title}
                          </div>

                          {/* Layer 2.5: ADR-0007 Scheduling Metadata Pills */}
                          {(card.complexity ||
                            card.tMachine ||
                            (card.dependsOn && card.dependsOn.length > 0) ||
                            card.acceptanceType === 'review_agent' ||
                            card.acceptanceType === 'ask_human' ||
                            card.lifecycle === 'ephemeral') && (
                            <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono-code">
                              {card.complexity && (
                                <span
                                  className={`rounded px-1.5 py-0.5 ${
                                    card.complexity === 'high'
                                      ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                      : card.complexity === 'medium'
                                        ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                                        : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  }`}
                                >
                                  {card.complexity}
                                </span>
                              )}
                              {card.tMachine && (
                                <span className="rounded bg-elevated px-1.5 py-0.5 text-secondary">
                                  @{card.tMachine}
                                </span>
                              )}
                              {card.dependsOn && card.dependsOn.length > 0 && (
                                <span className="rounded bg-sky-500/12 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
                                  dep:{card.dependsOn.join(',')}
                                </span>
                              )}
                              {card.acceptanceType && card.acceptanceType !== 'dispatcher_quick' && (
                                <span className="rounded bg-subtle px-1.5 py-0.5 text-muted">
                                  {card.acceptanceType}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Layer 3: Compact Assignee + jump icon */}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center justify-between gap-2 pt-1 text-[10.5px]"
                          >
                            <div className="flex items-center gap-1 min-w-0">
                              {assignee && <StatusDot status={assignee.status} size="sm" />}
                              <Select
                                size="xs"
                                variant="ghost"
                                mono
                                value={card.assigneeNodeId ?? ''}
                                options={assigneeOptions}
                                onChange={(v) => patchCard(card, { assigneeNodeId: v || null })}
                                className="max-w-[140px]"
                              />
                            </div>

                            {card.assigneeNodeId && (
                              <button
                                onClick={() => onJumpToNode(card.assigneeNodeId!)}
                                title={tr('打开 {0} 窗口', card.assigneeNodeId)}
                                className="opacity-60 hover:opacity-100 text-secondary hover:text-accent cursor-pointer"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* Clean Table View */
          <div className="h-full overflow-auto rounded-xl border border-hairline bg-surface">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead className="sticky top-0 z-10">
                <tr className="border-b border-hairline bg-elevated text-[11px] font-medium text-muted">
                  <th className="px-3 py-2 font-mono-code">ID</th>
                  <th className="px-3 py-2 min-w-[240px]">{tr('标题')}</th>
                  <th className="px-3 py-2">{tr('状态')}</th>
                  <th className="px-3 py-2">{tr('优先级')}</th>
                  <th className="px-3 py-2">{tr('认领节点')}</th>
                  {mission.kanbanFields.map((f) => (
                    <th key={f.key} className="px-3 py-2 whitespace-nowrap">
                      {f.label}
                    </th>
                  ))}
                  <th className="px-3 py-2">{tr('更新')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {filteredCards.map((card) => (
                  <tr key={card.id} className="hover:bg-elevated/35 transition-colors">
                    <td className="px-3 py-2 font-mono-code text-[11px] text-muted">
                      <button
                        onClick={() => {
                          setInspectCardId(card.id);
                          setInspectorTab('yaml');
                        }}
                        className="hover:text-accent cursor-pointer"
                      >
                        {card.id}
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <button
                        onClick={() => {
                          setInspectCardId(card.id);
                          setInspectorTab('edit');
                        }}
                        className="text-left font-medium text-primary hover:text-accent cursor-pointer"
                      >
                        {card.title}
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <Select
                        size="xs"
                        mono
                        value={card.status}
                        options={statusOptions}
                        onChange={(v) => patchCard(card, { status: v as KanbanStatus })}
                        className="w-24"
                      />
                    </td>
                    <td className="px-3 py-2 font-mono-code text-[11px]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[card.priority]}`} />
                        {card.priority}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <Select
                          size="xs"
                          mono
                          value={card.assigneeNodeId ?? ''}
                          options={assigneeOptions}
                          onChange={(v) => patchCard(card, { assigneeNodeId: v || null })}
                          className="w-32"
                        />
                        {card.assigneeNodeId && (
                          <button
                            onClick={() => onJumpToNode(card.assigneeNodeId!)}
                            className="text-muted hover:text-accent cursor-pointer"
                            title={tr('打开窗口')}
                          >
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </td>
                    {mission.kanbanFields.map((f) => (
                      <td key={f.key} className="px-3 py-2">
                        {f.options ? (
                          <Select
                            size="xs"
                            value={card.customValues[f.key] ?? ''}
                            options={[
                              { value: '', label: '-' },
                              ...f.options.map((opt) => ({ value: opt, label: opt })),
                            ]}
                            onChange={(v) =>
                              patchCard(card, {
                                customValues: {
                                  ...card.customValues,
                                  [f.key]: v,
                                },
                              })
                            }
                            className="min-w-[72px]"
                          />
                        ) : (
                          <input
                            key={`${card.id}-${f.key}-v${card.version}`}
                            defaultValue={card.customValues[f.key] ?? ''}
                            placeholder="—"
                            onBlur={(e) => {
                              const nextVal = e.target.value;
                              if (nextVal !== (card.customValues[f.key] ?? '')) {
                                patchCard(card, {
                                  customValues: {
                                    ...card.customValues,
                                    [f.key]: nextVal,
                                  },
                                });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                            }}
                            className="w-36 rounded border border-transparent bg-transparent px-1 py-0.5 font-mono-code text-[11px] text-secondary hover:border-hairline focus:border-accent focus:bg-canvas focus:text-primary focus:outline-none"
                          />
                        )}
                      </td>
                    ))}
                    <td className="px-3 py-2 font-mono-code text-[10.5px] text-muted whitespace-nowrap">
                      v{card.version} · {card.updatedAt}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Card Inspector Slide-Over */}
      {inspectedCard && (() => {
        const agentMetaSummaryParts: string[] = [];
        if (inspectedCard.complexity) {
          agentMetaSummaryParts.push(tr('复杂度 {0}', COMPLEXITY_LABELS[inspectedCard.complexity]));
        }
        if (inspectedCard.acceptanceType && inspectedCard.acceptanceType !== 'dispatcher_quick') {
          agentMetaSummaryParts.push(ACCEPTANCE_LABELS[inspectedCard.acceptanceType]);
        }
        if ((inspectedCard.dependsOn ?? []).length > 0) {
          agentMetaSummaryParts.push(tr('依赖 {0}', (inspectedCard.dependsOn ?? []).join(', ')));
        }
        if (inspectedCard.tMachine) {
          agentMetaSummaryParts.push(tr('设备 {0}', inspectedCard.tMachine));
        }
        const agentMetaSummary =
          agentMetaSummaryParts.length > 0 ? agentMetaSummaryParts.join(' · ') : tr('由 Agent 自动评估');

        return (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setInspectCardId(null);
                setShowInspectorAdvanced(false);
                setInspectorTab('edit');
              }
            }}
            className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
          >
            <div className="flex h-full w-full max-w-xl flex-col border-l border-strong bg-surface shadow-2xl">
              {/* Minimal Top Bar */}
              <div className="flex items-center justify-between border-b border-hairline px-5 py-3">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono-code text-[12.5px] font-semibold text-secondary">
                    {inspectedCard.id}
                  </span>
                  {inspectedCard.updatedAt && (
                    <span className="text-[11px] text-muted">{tr('更新于')} {inspectedCard.updatedAt}</span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setInspectorTab((t) => (t === 'edit' ? 'yaml' : 'edit'))}
                    title={inspectorTab === 'yaml' ? tr('返回详情视图') : tr('查看原始 YAML (cards/{0}.yaml)', inspectedCard.id)}
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 font-mono-code text-[11px] transition-colors cursor-pointer ${
                      inspectorTab === 'yaml'
                        ? 'bg-elevated text-primary'
                        : 'text-muted hover:bg-elevated hover:text-primary'
                    }`}
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    <span>YAML</span>
                  </button>
                  {onDeleteCard && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = inspectedCard.id;
                        setInspectCardId(null);
                        setShowInspectorAdvanced(false);
                        setInspectorTab('edit');
                        onDeleteCard(targetId);
                      }}
                      title={tr('删除卡片')}
                      className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-rose-500/12 hover:text-rose-600 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setInspectCardId(null);
                      setShowInspectorAdvanced(false);
                      setInspectorTab('edit');
                    }}
                    title={tr('关闭')}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {inspectorTab === 'edit' ? (
                <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
                  {/* Prominent editable title */}
                  <input
                    key={`title-${inspectedCard.id}-v${inspectedCard.version}`}
                    defaultValue={inspectedCard.title}
                    placeholder={tr('任务标题…')}
                    onBlur={(e) => {
                      const nextTitle = e.target.value.trim();
                      if (nextTitle && nextTitle !== inspectedCard.title) {
                        patchCard(inspectedCard, { title: nextTitle });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    className="w-full rounded-lg border border-transparent bg-transparent px-1.5 py-1 -mx-1.5 text-[18px] font-semibold text-primary placeholder:text-muted hover:border-hairline focus:border-accent focus:bg-canvas focus:outline-none transition-colors"
                  />

                  {/* Clean compact property bar */}
                  <div className="flex flex-wrap items-center gap-2 pb-4 border-b border-hairline">
                    <div className="w-[126px]">
                      <Select
                        size="sm"
                        value={inspectedCard.status}
                        options={statusOptions}
                        onChange={(v) => patchCard(inspectedCard, { status: v as KanbanStatus })}
                        className="w-full"
                      />
                    </div>
                    <div className="w-[86px]">
                      <Select
                        size="sm"
                        value={inspectedCard.priority}
                        options={priorityOptions}
                        onChange={(v) =>
                          patchCard(inspectedCard, { priority: v as 'P0' | 'P1' | 'P2' })
                        }
                        className="w-full"
                      />
                    </div>
                    <div className="min-w-[140px] flex-1 max-w-[210px]">
                      <Select
                        size="sm"
                        mono
                        value={inspectedCard.assigneeNodeId ?? ''}
                        options={assigneeOptions}
                        onChange={(v) => patchCard(inspectedCard, { assigneeNodeId: v || null })}
                        align="left"
                        className="w-full"
                      />
                    </div>
                    {inspectedCard.assigneeNodeId && (
                      <button
                        type="button"
                        onClick={() => {
                          const target = inspectedCard.assigneeNodeId!;
                          setInspectCardId(null);
                          onJumpToNode(target);
                        }}
                        title={tr('打开 {0} 窗口', inspectedCard.assigneeNodeId)}
                        className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-hairline bg-canvas px-2.5 text-[12px] font-medium text-secondary hover:border-accent hover:text-primary transition-colors cursor-pointer"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>{tr('打开窗口')}</span>
                      </button>
                    )}
                  </div>

                  {/* Spacious Task Description */}
                  <div className="space-y-1.5">
                    <label className="block text-[12px] font-medium text-secondary">{tr('任务描述')}</label>
                    <textarea
                      key={`summary-${inspectedCard.id}-v${inspectedCard.version}`}
                      rows={6}
                      defaultValue={inspectedCard.summary}
                      placeholder={tr('补充任务背景、目标或具体要求…')}
                      onBlur={(e) => {
                        const nextSummary = e.target.value;
                        if (nextSummary !== inspectedCard.summary) {
                          patchCard(inspectedCard, { summary: nextSummary });
                        }
                      }}
                      className="min-h-[140px] w-full resize-y rounded-xl border border-hairline bg-canvas/70 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-primary placeholder:text-muted focus:border-accent focus:bg-canvas focus:outline-none"
                    />
                  </div>

                  {/* Show Acceptance Criteria directly only when already filled */}
                  {inspectedCard.acceptanceCriteria && (
                    <div className="space-y-1.5">
                      <label className="block text-[12px] font-medium text-secondary">{tr('验收标准')}</label>
                      <textarea
                        key={`ac-top-${inspectedCard.id}-v${inspectedCard.version}`}
                        rows={2}
                        defaultValue={inspectedCard.acceptanceCriteria}
                        onBlur={(e) =>
                          patchCard(inspectedCard, {
                            acceptanceCriteria: e.target.value.trim() || null,
                          })
                        }
                        className="w-full resize-y rounded-xl border border-hairline bg-canvas/70 px-3.5 py-2 text-[13px] leading-relaxed text-primary focus:border-accent focus:bg-canvas focus:outline-none"
                      />
                    </div>
                  )}

                  {onUpdateRequirement && (
                    <RequirementReview key={inspectedCard.id + inspectedCard.requirement?.revision}
                      mission={mission} card={inspectedCard} onUpdate={onUpdateRequirement} />
                  )}

                  {/* Custom Fields (compact 2-col grid if present) */}
                  {mission.kanbanFields.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      {mission.kanbanFields.map((field) => (
                        <div key={field.key}>
                          <label className="block text-[11.5px] font-medium text-secondary mb-1">
                            {field.label}
                          </label>
                          {field.options ? (
                            <Select
                              size="sm"
                              value={inspectedCard.customValues[field.key] ?? ''}
                              options={[
                                { value: '', label: '-' },
                                ...field.options.map((opt) => ({ value: opt, label: opt })),
                              ]}
                              onChange={(v) =>
                                patchCard(inspectedCard, {
                                  customValues: {
                                    ...inspectedCard.customValues,
                                    [field.key]: v,
                                  },
                                })
                              }
                              className="w-full"
                            />
                          ) : (
                            <input
                              key={`field-${inspectedCard.id}-${field.key}-v${inspectedCard.version}`}
                              defaultValue={inspectedCard.customValues[field.key] ?? ''}
                              onBlur={(e) => {
                                const nextVal = e.target.value;
                                if (nextVal !== (inspectedCard.customValues[field.key] ?? '')) {
                                  patchCard(inspectedCard, {
                                    customValues: {
                                      ...inspectedCard.customValues,
                                      [field.key]: nextVal,
                                    },
                                  });
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              }}
                              className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-[12.5px] text-primary focus:border-accent focus:outline-none"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Collapsible Agent & Scheduling Metadata (hidden by default to reduce clutter) */}
                  <div className="rounded-xl border border-hairline bg-canvas/40">
                    <button
                      type="button"
                      onClick={() => setShowInspectorAdvanced((v) => !v)}
                      className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-elevated/40 rounded-xl transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-secondary shrink-0">
                        {showInspectorAdvanced ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>{tr('Agent 调度与验收配置')}</span>
                      </span>
                      {!showInspectorAdvanced && (
                        <span className="truncate text-[11.5px] text-muted">
                          {agentMetaSummary}
                        </span>
                      )}
                    </button>

                    {showInspectorAdvanced && (
                      <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-hairline text-[12px]">
                        <div className="grid grid-cols-3 gap-2 pt-2">
                          <div>
                            <label className="block text-[11px] text-muted mb-1">{tr('复杂度')}</label>
                            <select
                              value={inspectedCard.complexity ?? ''}
                              onChange={(e) =>
                                patchCard(inspectedCard, {
                                  complexity: (e.target.value || null) as CardComplexity | null,
                                })
                              }
                              className="h-8 w-full rounded-lg border border-hairline bg-surface px-2 text-[12px] text-primary"
                            >
                              <option value="">{tr('待 Agent 评估')}</option>
                              <option value="low">{COMPLEXITY_LABELS.low}</option>
                              <option value="medium">{COMPLEXITY_LABELS.medium}</option>
                              <option value="high">{COMPLEXITY_LABELS.high}</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] text-muted mb-1">{tr('验收方式')}</label>
                            <select
                              value={inspectedCard.acceptanceType ?? 'dispatcher_quick'}
                              onChange={(e) =>
                                patchCard(inspectedCard, {
                                  acceptanceType: e.target.value as CardAcceptanceType,
                                })
                              }
                              className="h-8 w-full rounded-lg border border-hairline bg-surface px-2 text-[12px] text-primary"
                            >
                              <option value="dispatcher_quick">
                                {ACCEPTANCE_LABELS.dispatcher_quick}
                              </option>
                              <option value="review_agent">
                                {ACCEPTANCE_LABELS.review_agent}
                              </option>
                              <option value="ask_human">{ACCEPTANCE_LABELS.ask_human}</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] text-muted mb-1">{tr('节点周期')}</label>
                            <select
                              value={inspectedCard.lifecycle ?? 'ephemeral'}
                              onChange={(e) =>
                                patchCard(inspectedCard, {
                                  lifecycle: e.target.value as NodeLifecycle,
                                })
                              }
                              className="h-8 w-full rounded-lg border border-hairline bg-surface px-2 text-[12px] text-primary"
                            >
                              <option value="ephemeral">{LIFECYCLE_LABELS.ephemeral}</option>
                              <option value="normal">{LIFECYCLE_LABELS.normal}</option>
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] text-muted mb-1">{tr('目标设备')}</label>
                            <Select
                              size="md"
                              mono
                              searchable
                              allowCustom
                              customPlaceholder={tr('输入机器名…')}
                              ariaLabel={tr('目标设备')}
                              value={inspectedCard.tMachine ?? ''}
                              options={buildMachineSelectOptions({
                                machines: availableMachines,
                                extraMachines: mission.nodes.map((n) => n.hc.machine),
                                currentMachine: inspectedCard.tMachine ?? '',
                                emptyOptionLabel: tr('由调度决定'),
                              })}
                              onChange={(v) =>
                                patchCard(inspectedCard, { tMachine: v.trim() || null })
                              }
                              minMenuWidth={200}
                              className="w-full"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-muted mb-1">{tr('前置依赖')}</label>
                            <input
                              key={`dep-${inspectedCard.id}-v${inspectedCard.version}`}
                              defaultValue={(inspectedCard.dependsOn ?? []).join(', ')}
                              placeholder={tr('如 KB-01, KB-02')}
                              onBlur={(e) =>
                                patchCard(inspectedCard, {
                                  dependsOn: e.target.value
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                })
                              }
                              className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] text-muted mb-1">{tr('目标工作区')}</label>
                          <DirectoryPicker
                            selectOnNavigate={false}
                            size="sm"
                            ariaLabel={tr('目标工作区')}
                            key={inspectedCard.id}
                            value={inspectedCard.tWorkspace ?? ''}
                            machine={inspectedCard.tMachine || 'local'}
                            liveMode={liveMode}
                            allowClear
                            placeholder={tr('留空继承 Mission 工作区')}
                            onChange={(v) =>
                              patchCard(inspectedCard, { tWorkspace: v.trim() || null })
                            }
                            className="h-8 bg-surface"
                          />
                        </div>

                        {!inspectedCard.acceptanceCriteria && (
                          <div>
                            <label className="block text-[11px] text-muted mb-1">{tr('验收标准')}</label>
                            <textarea
                              key={`ac-${inspectedCard.id}-v${inspectedCard.version}`}
                              rows={2}
                              defaultValue={inspectedCard.acceptanceCriteria ?? ''}
                              placeholder={tr('可选：测试命令或产出文件预期')}
                              onBlur={(e) =>
                                patchCard(inspectedCard, {
                                  acceptanceCriteria: e.target.value.trim() || null,
                                })
                              }
                              className="w-full resize-y rounded-lg border border-hairline bg-surface p-2 text-[12px] text-primary placeholder:text-muted"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 overflow-auto bg-terminal p-5">
                  <pre className="font-mono-code text-[12px] leading-relaxed text-zinc-200 whitespace-pre-wrap">
                    {generateKanbanCardYaml(inspectedCard)}
                  </pre>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* _schema.yaml Drawer */}
      {showSchemaDrawer && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowSchemaDrawer(false);
          }}
          className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
        >
          <div className="flex h-full w-full max-w-lg flex-col border-l border-strong bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3">
              <span className="font-mono-code text-[13px] font-semibold text-primary">
                shared/kanban/_schema.yaml
              </span>
              <button
                onClick={() => setShowSchemaDrawer(false)}
                className="rounded-lg p-1 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-terminal p-5">
              <pre className="font-mono-code text-[12px] leading-relaxed text-zinc-200 whitespace-pre-wrap">
                {schemaYaml}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Create Card Modal — Linear-style lightweight quick create */}
      {showNewCard && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowNewCard(false);
              setShowCreateAdvanced(false);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
        >
          <form
            onSubmit={handleCreateCardSubmit}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && cardTitle.trim()) {
                e.preventDefault();
                e.currentTarget.requestSubmit();
              }
            }}
            className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3">
              <h3 className="text-[14px] font-semibold text-primary">{tr('新建任务')}</h3>
              <button
                type="button"
                onClick={() => {
                  setShowNewCard(false);
                  setShowCreateAdvanced(false);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
              {/* Primary User Inputs: Title + Spacious Description */}
              <input
                required
                autoFocus
                value={cardTitle}
                onChange={(e) => setCardTitle(e.target.value)}
                placeholder={tr('任务标题…')}
                className="w-full rounded-lg border border-transparent bg-transparent px-1 py-1 -mx-1 text-[16px] font-semibold text-primary placeholder:text-muted focus:border-accent focus:bg-canvas focus:outline-none"
              />

              <textarea
                rows={5}
                value={cardSummary}
                onChange={(e) => setCardSummary(e.target.value)}
                placeholder={tr('补充任务背景、目标或具体要求（可选）…')}
                className="min-h-[120px] w-full resize-y rounded-xl border border-hairline bg-canvas/70 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-primary placeholder:text-muted focus:border-accent focus:bg-canvas focus:outline-none"
              />

              {/* Lightweight inline metadata strip */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <div className="w-[122px]">
                  <Select
                    size="sm"
                    value={cardStatus}
                    options={statusOptions}
                    onChange={(v) => setCardStatus(v as KanbanStatus)}
                    className="w-full"
                  />
                </div>
                <div className="w-[86px]">
                  <Select
                    size="sm"
                    value={cardPriority}
                    options={priorityOptions}
                    onChange={(v) => setCardPriority(v as 'P0' | 'P1' | 'P2')}
                    className="w-full"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateAdvanced((v) => !v)}
                  className="ml-auto inline-flex h-7.5 items-center gap-1 rounded-lg px-2 text-[12px] text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  {showCreateAdvanced ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>{tr('更多选项（默认由 Agent 填充）')}</span>
                </button>
              </div>

              {/* Collapsed Agent / Scheduling / Custom Fields */}
              {showCreateAdvanced && (
                <div className="rounded-xl border border-hairline bg-canvas/40 p-3.5 space-y-3 text-[12px]">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('指定认领节点')}</label>
                      <Select
                        size="sm"
                        mono
                        value={cardAssignee}
                        options={assigneeOptions}
                        onChange={setCardAssignee}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('前置依赖')}</label>
                      <input
                        value={cardDependsOnRaw}
                        onChange={(e) => setCardDependsOnRaw(e.target.value)}
                        placeholder={tr('如 KB-01, KB-02')}
                        className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-muted mb-1">{tr('验收标准')}</label>
                    <input
                      value={cardAcceptanceCriteria}
                      onChange={(e) => setCardAcceptanceCriteria(e.target.value)}
                      placeholder={tr('可选：测试命令或产出文件预期')}
                      className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary placeholder:text-muted"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('复杂度')}</label>
                      <select
                        value={cardComplexity}
                        onChange={(e) => setCardComplexity(e.target.value)}
                        className="h-8 w-full rounded-lg border border-hairline bg-surface px-2 text-[12px] text-primary"
                      >
                        <option value="">{tr('待 Agent 评估')}</option>
                        <option value="low">{COMPLEXITY_LABELS.low}</option>
                        <option value="medium">{COMPLEXITY_LABELS.medium}</option>
                        <option value="high">{COMPLEXITY_LABELS.high}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('验收方式')}</label>
                      <select
                        value={cardAcceptanceType}
                        onChange={(e) => setCardAcceptanceType(e.target.value as CardAcceptanceType)}
                        className="h-8 w-full rounded-lg border border-hairline bg-surface px-2 text-[12px] text-primary"
                      >
                        <option value="dispatcher_quick">
                          {ACCEPTANCE_LABELS.dispatcher_quick}
                        </option>
                        <option value="review_agent">{ACCEPTANCE_LABELS.review_agent}</option>
                        <option value="ask_human">{ACCEPTANCE_LABELS.ask_human}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('节点周期')}</label>
                      <select
                        value={cardLifecycle}
                        onChange={(e) => setCardLifecycle(e.target.value as NodeLifecycle)}
                        className="h-8 w-full rounded-lg border border-hairline bg-surface px-2 text-[12px] text-primary"
                      >
                        <option value="ephemeral">{LIFECYCLE_LABELS.ephemeral}</option>
                        <option value="normal">{LIFECYCLE_LABELS.normal}</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('目标设备')}</label>
                      <Select
                        size="md"
                        mono
                        searchable
                        allowCustom
                        customPlaceholder={tr('输入机器名…')}
                        ariaLabel={tr('目标设备')}
                        value={cardTMachine}
                        options={buildMachineSelectOptions({
                          machines: availableMachines,
                          extraMachines: mission.nodes.map((n) => n.hc.machine),
                          currentMachine: cardTMachine,
                          emptyOptionLabel: tr('由调度决定'),
                        })}
                        onChange={(next) => {
                          if (next !== cardTMachine) setCardTWorkspace('');
                          setCardTMachine(next);
                        }}
                        minMenuWidth={200}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-muted mb-1">{tr('目标工作区')}</label>
                      <DirectoryPicker
                        selectOnNavigate={false}
                        size="sm"
                        ariaLabel={tr('目标工作区')}
                        value={cardTWorkspace}
                        machine={cardTMachine || 'local'}
                        liveMode={liveMode}
                        allowClear
                        placeholder={tr('留空继承 Mission 工作区')}
                        onChange={setCardTWorkspace}
                        className="h-8 bg-surface"
                      />
                    </div>
                  </div>

                  {mission.kanbanFields.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 border-t border-hairline">
                      {mission.kanbanFields.map((field) => (
                        <div key={field.key}>
                          <label className="block text-[11px] text-muted mb-1">{field.label}</label>
                          {field.options ? (
                            <Select
                              size="sm"
                              value={cardCustomValues[field.key] ?? ''}
                              options={[
                                { value: '', label: '-' },
                                ...field.options.map((opt) => ({ value: opt, label: opt })),
                              ]}
                              onChange={(v) =>
                                setCardCustomValues((prev) => ({ ...prev, [field.key]: v }))
                              }
                              className="w-full"
                            />
                          ) : (
                            <input
                              value={cardCustomValues[field.key] ?? ''}
                              onChange={(e) =>
                                setCardCustomValues((prev) => ({
                                  ...prev,
                                  [field.key]: e.target.value,
                                }))
                              }
                              className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-hairline bg-elevated/30 px-5 py-3">
              <span className="text-[11px] text-muted">{tr('⌘↵ 快速创建')}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowNewCard(false);
                    setShowCreateAdvanced(false);
                  }}
                  className="h-8 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] text-secondary hover:bg-elevated cursor-pointer"
                >
                  {tr('取消')}
                </button>
                <button
                  type="submit"
                  disabled={!cardTitle.trim()}
                  className="h-8 rounded-lg bg-accent px-4 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-45 cursor-pointer"
                >
                  {tr('创建')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Add Custom Field Modal */}
      {showNewField && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowNewField(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <form
            onSubmit={handleCreateFieldSubmit}
            className="w-full max-w-md rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <h3 className="text-[14px] font-semibold text-primary">{tr('添加自定义字段')}</h3>
              <button
                type="button"
                onClick={() => setShowNewField(false)}
                className="text-secondary hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-[12px]">
              <div>
                <label className="text-[11px] text-muted">{tr('字段名')}</label>
                <input
                  required
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  placeholder={tr('如：GPU 卡号 / 论文章节')}
                  className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-primary focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted">{tr('枚举值（逗号分隔，可留空）')}</label>
                <input
                  value={fieldOptionsRaw}
                  onChange={(e) => setFieldOptionsRaw(e.target.value)}
                  placeholder="Sec 3, Sec 4.2, Sec 4.3"
                  className="mt-1 w-full rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-primary focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-hairline bg-elevated/40 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowNewField(false)}
                className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-secondary cursor-pointer"
              >
                {tr('取消')}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-accent px-3.5 py-1.5 text-[12px] font-medium cursor-pointer"
              >
                {tr('添加')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
