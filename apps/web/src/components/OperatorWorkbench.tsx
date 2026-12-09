import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Cpu,
  FolderOpen,
  Maximize2,
  PanelRight,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Target,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { HarnessClient, Mission, MuhoNode, NodeStatus, OperatorSession, ThemeId } from '../types/muho';
import { ModelEffortFields } from './ModelEffortPicker';
import { Select } from './Select';
import { StatusDot } from './StatusBadge';
import { XtermCanvas, XtermCanvasHandle } from './XtermCanvas';

export interface CreateOperatorPayload {
  title?: string;
  client: HarnessClient | 'terminal';
  model?: string | null;
  effort?: string | null;
  cwd?: string;
  missionId?: string;
}

export interface UpdateOperatorPayload {
  title?: string;
  client?: HarnessClient | 'terminal';
  model?: string | null;
  effort?: string | null;
  cwd?: string;
  restart?: boolean;
}

interface OperatorWorkbenchProps {
  mode: 'full' | 'drawer';
  visible: boolean;
  liveMode: boolean;
  theme: ThemeId;
  muhoHome: string;
  operators: OperatorSession[];
  activeOperatorId: string | null;
  activeMission: Mission | null;
  defaultClient?: HarnessClient;
  creating?: boolean;
  onSelectOperator: (id: string) => void;
  onCreateOperator: (payload: CreateOperatorPayload) => Promise<void>;
  onUpdateOperator: (id: string, patch: UpdateOperatorPayload) => Promise<void>;
  onRestartOperator: (id: string) => Promise<void>;
  onDeleteOperator: (id: string) => Promise<void>;
  onExpandToFull?: () => void;
  onSwitchToDrawer?: () => void;
  onCloseDrawer?: () => void;
}

const HARNESS_OPTIONS: Array<{
  value: HarnessClient | 'terminal';
  label: string;
  meta: string;
}> = [
  { value: 'codex', label: 'Codex CLI', meta: '--yolo' },
  { value: 'claude', label: 'Claude Code', meta: '--dangerously-skip-permissions' },
  { value: 'agy', label: 'Antigravity (AGY)', meta: '--dangerously-skip-permissions' },
  { value: 'kimi', label: 'Kimi Code', meta: '--auto' },
  { value: 'pi', label: 'Pi Agent', meta: '原生免审批' },
  { value: 'opencode', label: 'OpenCode', meta: 'allow' },
  { value: 'terminal', label: '纯终端 (Shell)', meta: '无 Agent' },
];

const HARNESS_META: Record<
  HarnessClient | 'terminal',
  { label: string; color: string; icon: React.ReactNode }
> = {
  codex: {
    label: 'Codex',
    color: 'text-blue-600 dark:text-blue-400',
    icon: <Cpu className="h-3.5 w-3.5 shrink-0" />,
  },
  claude: {
    label: 'Claude',
    color: 'text-amber-600 dark:text-amber-400',
    icon: <Sparkles className="h-3.5 w-3.5 shrink-0" />,
  },
  agy: {
    label: 'AGY',
    color: 'text-violet-600 dark:text-violet-400',
    icon: <Sparkles className="h-3.5 w-3.5 shrink-0" />,
  },
  pi: {
    label: 'Pi',
    color: 'text-cyan-600 dark:text-cyan-400',
    icon: <Bot className="h-3.5 w-3.5 shrink-0" />,
  },
  opencode: {
    label: 'OpenCode',
    color: 'text-emerald-600 dark:text-emerald-400',
    icon: <TerminalIcon className="h-3.5 w-3.5 shrink-0" />,
  },
  kimi: {
    label: 'Kimi',
    color: 'text-rose-600 dark:text-rose-400',
    icon: <Sparkles className="h-3.5 w-3.5 shrink-0" />,
  },
  terminal: {
    label: 'Shell',
    color: 'text-secondary',
    icon: <TerminalIcon className="h-3.5 w-3.5 shrink-0" />,
  },
};

function mapOperatorStatusToDot(status: OperatorSession['hcStatus']): NodeStatus {
  if (status === 'stopped') return 'disconnected';
  if (status === 'error') return 'blocked';
  return status;
}

function buildSyntheticNode(op: OperatorSession): MuhoNode {
  return {
    id: op.id,
    description: op.title,
    parent: null,
    hc: {
      machine: 'local',
      space: op.hcSpace,
      tag: op.hcTag,
      paneId: op.hcAddress,
    },
    workspace: {
      path: op.cwd,
      effectivePath: op.cwd,
      isolation: 'none',
      description: 'Muho Global Operator workspace',
    },
    agent:
      op.client === 'terminal'
        ? null
        : {
            client: op.client,
            sessionId: op.sessionId ?? 'pending',
            role: 'Muho Global Operator',
            config: {
              ...(op.model ? { model: op.model } : {}),
              ...(op.effort ? { effort: op.effort } : {}),
            },
          },
    status: mapOperatorStatusToDot(op.hcStatus),
    reconcileState: op.hcStatus === 'stopped' ? 'stopped' : 'synced',
    queuedMessages: [],
    terminalLines: [
      {
        id: `op-init-${op.id}`,
        time: new Date(op.createdAt).toLocaleTimeString([], { hour12: false }),
        kind: 'muho',
        text: `[muho-operator] 全局总控会话已就绪（cwd: ${op.cwd}，完整 Operator CLI 权限）`,
      },
    ],
    sessionMirror: [],
  };
}

function shortenPath(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
}

export const OperatorWorkbench: React.FC<OperatorWorkbenchProps> = ({
  mode,
  visible,
  liveMode,
  theme,
  muhoHome,
  operators,
  activeOperatorId,
  activeMission,
  defaultClient = 'codex',
  creating = false,
  onSelectOperator,
  onCreateOperator,
  onUpdateOperator,
  onRestartOperator,
  onDeleteOperator,
  onExpandToFull,
  onSwitchToDrawer,
  onCloseDrawer,
}) => {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showConfigForm, setShowConfigForm] = useState(false);
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [injectedHint, setInjectedHint] = useState(false);
  const [opTabMenu, setOpTabMenu] = useState<{ opId: string; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!opTabMenu) return;
    const dismiss = () => setOpTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpTabMenu(null);
    };
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [opTabMenu]);

  // New session form state
  const [newTitle, setNewTitle] = useState('');
  const [newClient, setNewClient] = useState<HarnessClient | 'terminal'>(defaultClient);
  const [newModel, setNewModel] = useState('');
  const [newEffort, setNewEffort] = useState('');
  const [newCwd, setNewCwd] = useState('');

  // Edit active session config form state
  const [editTitle, setEditTitle] = useState('');
  const [editClient, setEditClient] = useState<HarnessClient | 'terminal'>('codex');
  const [editModel, setEditModel] = useState('');
  const [editEffort, setEditEffort] = useState('');
  const [editCwd, setEditCwd] = useState('');

  const xtermRefs = useRef<Map<string, XtermCanvasHandle | null>>(new Map());

  const activeOperator = useMemo(
    () => operators.find((o) => o.id === activeOperatorId) ?? operators[0] ?? null,
    [operators, activeOperatorId],
  );

  useEffect(() => {
    setNewClient(defaultClient);
  }, [defaultClient]);

  useEffect(() => {
    if (!activeOperator) {
      setShowConfigForm(false);
      return;
    }
    setEditTitle(activeOperator.title);
    setEditClient(activeOperator.client);
    setEditModel(activeOperator.model ?? '');
    setEditEffort(activeOperator.effort ?? '');
    setEditCwd(activeOperator.cwd);
  }, [activeOperator?.id, activeOperator?.updatedAt]);

  const handleOpenCreateForm = () => {
    setShowConfigForm(false);
    setNewTitle('');
    setNewClient(defaultClient);
    setNewModel('');
    setNewEffort('');
    setNewCwd(muhoHome || '');
    setShowCreateForm(true);
  };

  const handleSubmitCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await onCreateOperator({
      title: newTitle.trim() || undefined,
      client: newClient,
      model: newClient === 'terminal' ? null : newModel.trim() || undefined,
      effort: newClient === 'terminal' ? null : newEffort.trim() || undefined,
      cwd: newCwd.trim() || undefined,
      missionId: activeMission?.id,
    });
    setShowCreateForm(false);
  };

  const handleQuickCreate = async (client: HarnessClient | 'terminal') => {
    await onCreateOperator({
      client,
      missionId: activeMission?.id,
    });
  };

  const handleSubmitConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOperator) return;
    setSavingConfig(true);
    try {
      await onUpdateOperator(activeOperator.id, {
        title: editTitle.trim() || activeOperator.title,
        client: editClient,
        model: editClient === 'terminal' ? null : editModel.trim() || null,
        effort: editClient === 'terminal' ? null : editEffort.trim() || null,
        cwd: editCwd.trim() || muhoHome,
      });
      setShowConfigForm(false);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRestart = async (id: string) => {
    setRestartingId(id);
    try {
      await onRestartOperator(id);
    } finally {
      setRestartingId(null);
    }
  };

  const handleInjectMissionContext = () => {
    if (!activeOperator || !activeMission) return;
    const handle = xtermRefs.current.get(activeOperator.id);
    const snippet = `针对当前 Mission "${activeMission.id}" (${activeMission.name})：`;
    if (handle?.sendRaw(snippet)) {
      handle.focus();
      setInjectedHint(true);
      window.setTimeout(() => setInjectedHint(false), 1600);
    }
  };

  const activeMeta = activeOperator ? HARNESS_META[activeOperator.client] : null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas">
      {/* Top Tab Strip (40px, aligned with Herdr / Topology tab strip) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-rail/60 px-2 select-none">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          {/* Brand pill in drawer mode */}
          <div className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold text-primary">
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            <span>总控台</span>
          </div>

          {operators.length > 0 && (
            <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5 shrink-0" />
          )}

          {/* Multi-session Operator Tabs */}
          {operators.map((op) => {
            const isActive = activeOperator?.id === op.id;
            const meta = HARNESS_META[op.client];
            return (
              <div
                key={op.id}
                onClick={() => {
                  setShowCreateForm(false);
                  onSelectOperator(op.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpTabMenu({ opId: op.id, x: e.clientX, y: e.clientY });
                }}
                title={`${op.title} · ${meta.label} (${op.hcStatus}) — 右键打开操作菜单`}
                className={`group inline-flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-lg pl-2.5 pr-1.5 text-[12px] transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-surface text-primary border border-hairline shadow-2xs font-medium'
                    : 'text-secondary hover:bg-elevated/70 hover:text-primary border border-transparent'
                }`}
              >
                <StatusDot status={mapOperatorStatusToDot(op.hcStatus)} size="sm" />
                <span className={meta.color}>{meta.icon}</span>
                <span className="truncate text-[12px]">{op.title}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onDeleteOperator(op.id);
                  }}
                  title="关闭并移除该总控会话"
                  className={`ml-0.5 flex h-4 w-4 items-center justify-center rounded text-muted hover:bg-elevated hover:text-primary transition-opacity cursor-pointer ${
                    isActive ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover:opacity-80'
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          {/* "+" New Operator Session button */}
          <button
            type="button"
            onClick={() => (showCreateForm ? setShowCreateForm(false) : handleOpenCreateForm())}
            disabled={creating}
            title="新建总控会话"
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              showCreateForm
                ? 'bg-surface text-primary border border-hairline'
                : 'text-muted hover:bg-elevated hover:text-primary'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right actions: Full <-> Drawer & Close */}
        <div className="flex items-center gap-1 shrink-0">
          {mode === 'drawer' && onExpandToFull && (
            <button
              type="button"
              onClick={onExpandToFull}
              title="全屏打开总控台"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          {mode === 'full' && onSwitchToDrawer && (
            <button
              type="button"
              onClick={onSwitchToDrawer}
              title="切换为右侧分屏（边对话边看拓扑）"
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-secondary hover:text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span>分屏看拓扑</span>
            </button>
          )}
          {mode === 'drawer' && onCloseDrawer && (
            <button
              type="button"
              onClick={onCloseDrawer}
              title="收起总控抽屉 (⌘J)"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Create New Operator Session Panel */}
      {opTabMenu && (() => {
        const targetOp = operators.find((o) => o.id === opTabMenu.opId);
        if (!targetOp) return null;
        return (
          <div
            style={{
              left: Math.min(opTabMenu.x, window.innerWidth - 224),
              top: Math.min(opTabMenu.y, window.innerHeight - 150),
            }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-50 w-52 rounded-xl border border-strong bg-surface p-1 shadow-xl text-[12px] select-none"
          >
            <div className="px-2.5 py-1 text-[10.5px] font-medium text-muted truncate border-b border-hairline mb-1">
              {targetOp.title}
            </div>
            <button
              type="button"
              disabled={restartingId === targetOp.id}
              onClick={() => {
                setOpTabMenu(null);
                void handleRestart(targetOp.id);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw
                className={`h-3.5 w-3.5 text-emerald-500 ${restartingId === targetOp.id ? 'animate-spin' : ''}`}
              />
              <span>重启终端并重载环境</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOpTabMenu(null);
                onSelectOperator(targetOp.id);
                setShowCreateForm(false);
                setShowConfigForm(true);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>配置 Harness / 模型</span>
            </button>
            <div className="my-1 h-px bg-[var(--border-hairline)]" />
            <button
              type="button"
              onClick={() => {
                setOpTabMenu(null);
                void onDeleteOperator(targetOp.id);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>关闭并移除会话</span>
            </button>
          </div>
        );
      })()}

      {showCreateForm && (
        <form
          onSubmit={handleSubmitCreate}
          className="shrink-0 border-b border-hairline bg-rail/40 px-4 py-3 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-semibold text-primary">新建全局总控会话</span>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="text-[12px] text-muted hover:text-primary cursor-pointer"
            >
              取消
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-medium text-secondary mb-1">Harness</label>
              <Select
                size="sm"
                value={newClient}
                onChange={(val) => {
                  setNewClient(val as HarnessClient | 'terminal');
                  setNewModel('');
                  setNewEffort('');
                }}
                options={HARNESS_OPTIONS}
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-secondary mb-1">
                会话名称（可选）
              </label>
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="留空自动命名，如 Codex 总控 #2"
                className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {newClient !== 'terminal' && (
            <ModelEffortFields
              client={newClient}
              model={newModel}
              effort={newEffort}
              liveMode={liveMode}
              size="sm"
              onChangeModel={setNewModel}
              onChangeEffort={setNewEffort}
            />
          )}

          <div className="flex items-end gap-2">
            <div className="flex-1 min-w-0">
              <label className="block text-[11px] font-medium text-secondary mb-1">
                工作目录（默认 MUHO_HOME）
              </label>
              <input
                type="text"
                value={newCwd}
                onChange={(e) => setNewCwd(e.target.value)}
                placeholder={muhoHome || '~/.muho'}
                className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[11.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? '启动中...' : '启动会话'}
            </button>
          </div>
        </form>
      )}

      {/* Active Operator Session Control Strip */}
      {activeOperator && activeMeta && (
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-surface/60 px-3 text-[12px] select-none">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                setShowConfigForm((v) => !v);
              }}
              title="点击切换 Harness / 模型 / Effort 或目录"
              className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-elevated transition-colors cursor-pointer shrink-0"
            >
              <span className={activeMeta.color}>{activeMeta.icon}</span>
              <span className="font-medium text-primary">{activeMeta.label}</span>
              {activeOperator.model && (
                <span className="font-mono-code text-[11px] text-secondary truncate max-w-[140px]">
                  {activeOperator.model}
                </span>
              )}
              {activeOperator.effort && (
                <span className="rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
                  {activeOperator.effort}
                </span>
              )}
            </button>

            <span
              className="hidden sm:inline-flex items-center gap-1 text-[11px] text-muted font-mono-code truncate"
              title={activeOperator.cwd}
            >
              <FolderOpen className="h-3 w-3 shrink-0" />
              {shortenPath(activeOperator.cwd)}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {activeMission && activeOperator.hcStatus !== 'stopped' && (
              <button
                type="button"
                onClick={handleInjectMissionContext}
                title={`将当前 Mission (${activeMission.id}) 前缀填入输入框，不自动回车`}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-[11px] font-medium text-secondary hover:text-primary hover:bg-elevated transition-colors cursor-pointer"
              >
                {injectedHint ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    <span>已填入</span>
                  </>
                ) : (
                  <>
                    <Target className="h-3 w-3 text-accent" />
                    <span className="max-w-[110px] truncate">{activeMission.id}</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                setShowConfigForm((v) => !v);
              }}
              title="配置 Harness / 模型 / 目录"
              className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                showConfigForm
                  ? 'bg-elevated text-primary'
                  : 'text-muted hover:bg-elevated hover:text-primary'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void handleRestart(activeOperator.id)}
              disabled={restartingId === activeOperator.id}
              title="重启当前总控终端"
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RotateCcw
                className={`h-3.5 w-3.5 ${restartingId === activeOperator.id ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </div>
      )}

      {/* Inline Edit Active Session Config Panel */}
      {activeOperator && showConfigForm && (
        <form
          onSubmit={handleSubmitConfig}
          className="shrink-0 border-b border-hairline bg-rail/40 px-4 py-3 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-semibold text-primary">
              调整总控会话配置（变更 Harness / 模型 / 目录将自动重启该终端）
            </span>
            <button
              type="button"
              onClick={() => setShowConfigForm(false)}
              className="text-[12px] text-muted hover:text-primary cursor-pointer"
            >
              取消
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-medium text-secondary mb-1">Harness</label>
              <Select
                size="sm"
                value={editClient}
                onChange={(val) => {
                  const next = val as HarnessClient | 'terminal';
                  setEditClient(next);
                  if (next !== activeOperator.client) {
                    setEditModel('');
                    setEditEffort('');
                  }
                }}
                options={HARNESS_OPTIONS}
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-secondary mb-1">会话名称</label>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-primary focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {editClient !== 'terminal' && (
            <ModelEffortFields
              client={editClient}
              model={editModel}
              effort={editEffort}
              liveMode={liveMode}
              size="sm"
              onChangeModel={setEditModel}
              onChangeEffort={setEditEffort}
            />
          )}

          <div className="flex items-end gap-2">
            <div className="flex-1 min-w-0">
              <label className="block text-[11px] font-medium text-secondary mb-1">工作目录</label>
              <input
                type="text"
                value={editCwd}
                onChange={(e) => setEditCwd(e.target.value)}
                className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[11.5px] text-primary focus:border-accent focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setShowConfigForm(false);
                void onDeleteOperator(activeOperator.id);
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除
            </button>
            <button
              type="submit"
              disabled={savingConfig}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              {savingConfig ? '应用中...' : '应用并生效'}
            </button>
          </div>
        </form>
      )}

      {/* Empty State when no Operator sessions exist */}
      {operators.length === 0 && !showCreateForm && (
        <div className="flex flex-1 min-h-0 flex-col items-center justify-center px-6 py-8 text-center select-none">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-hairline bg-rail text-accent">
            <Sparkles className="h-5 w-5" />
          </div>
          <h3 className="mt-4 text-[15.5px] font-semibold text-primary">全局总控台（Operator）</h3>
          <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-secondary">
            在所有 Mission 之上直接运行 Codex / Claude / AGY / Kimi，内置完整{' '}
            <span className="font-mono-code text-[12px] text-primary">muho</span> CLI
            总控权限——新建 Mission、派生节点、管理看板、跨节点协作一步到位，且由 hc-core
            托管、重启 Muho 不中断。
          </p>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleQuickCreate(defaultClient)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {creating ? '启动中...' : `启动 ${HARNESS_META[defaultClient].label} 总控`}
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={handleOpenCreateForm}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-strong bg-surface px-3.5 text-[13px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              自定义 Harness / 模型
            </button>
          </div>
        </div>
      )}

      {/* Persistent mounted Operator terminal tabs: switching tabs or Full <-> Drawer never drops WS */}
      {operators.map((op) => {
        const isCurrent = activeOperator?.id === op.id;
        const isTabVisible = visible && isCurrent;
        const isStopped = op.hcStatus === 'stopped' || !op.hcAddress;
        const liveWsUrl =
          liveMode && !isStopped
            ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/operators/${encodeURIComponent(op.id)}/terminal`
            : undefined;
        const syntheticNode = buildSyntheticNode(op);

        return (
          <div
            key={op.id}
            className={isCurrent ? 'relative flex flex-1 min-h-0 flex-col' : 'hidden'}
          >
            {isStopped && liveMode ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <div className="text-[13.5px] font-medium text-primary">
                  该总控终端当前未运行（{op.title}）
                </div>
                <p className="text-[12px] text-secondary max-w-xs">
                  进程已退出或被关闭，点击下方按钮即可按当前 Harness 配置重新拉起。
                </p>
                <button
                  type="button"
                  onClick={() => void handleRestart(op.id)}
                  disabled={restartingId === op.id}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  <RotateCcw
                    className={`h-3.5 w-3.5 ${restartingId === op.id ? 'animate-spin' : ''}`}
                  />
                  {restartingId === op.id ? '启动中...' : '重新启动'}
                </button>
              </div>
            ) : (
              <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
                <XtermCanvas
                  ref={(handle) => {
                    xtermRefs.current.set(op.id, handle);
                  }}
                  node={syntheticNode}
                  theme={theme}
                  visible={isTabVisible}
                  liveWsUrl={liveWsUrl}
                  bannerSubtitle={`Muho Global Operator (${op.hcSpace}/${op.hcTag})`}
                  onSubmitInput={() => {}}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
