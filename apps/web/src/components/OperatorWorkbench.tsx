import { tr, getLocale } from '../i18n';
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
  Settings,
  SlidersHorizontal,
  Sparkles,
  Target,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import {
  GlossaryTriggerModifier,
  HarnessClient,
  Mission,
  MuhoNode,
  NodeStatus,
  OperatorDefaults,
  OperatorSession,
  TerminalTermCapture,
  ThemeId,
} from '../types/muho';
import { ModelEffortFields } from './ModelEffortPicker';
import { Select } from './Select';
import { StatusDot } from './StatusBadge';
import { XtermCanvas, XtermCanvasHandle } from './XtermCanvas';

export interface CreateOperatorPayload {
  title?: string;
  client?: HarnessClient | 'terminal';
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
  operatorDefaults: OperatorDefaults;
  creating?: boolean;
  onSelectOperator: (id: string) => void;
  onCreateOperator: (payload: CreateOperatorPayload) => Promise<void>;
  onUpdateOperator: (id: string, patch: UpdateOperatorPayload) => Promise<void>;
  onRestartOperator: (id: string, options?: { fresh?: boolean }) => Promise<void>;
  onEnsureOperatorAlive?: (
    id: string,
  ) => Promise<{ ok: boolean; status: string; error?: string }>;
  onDeleteOperator: (id: string) => Promise<void>;
  onOpenOperatorSettings?: () => void;
  onExpandToFull?: () => void;
  onSwitchToDrawer?: () => void;
  onCloseDrawer?: () => void;
  glossaryEnabled?: boolean;
  glossaryTrigger?: GlossaryTriggerModifier;
  glossaryContextLines?: number;
  onCaptureGlossaryTerm?: (capture: TerminalTermCapture) => void;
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
  { value: 'pi', label: 'Pi Agent', get meta() { return tr('原生免审批'); } },
  { value: 'opencode', label: 'OpenCode', meta: 'allow' },
  { value: 'terminal', get label() { return tr('纯终端 (Shell)'); }, get meta() { return tr('无 Agent'); } },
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
        time: new Date(op.createdAt).toLocaleTimeString(getLocale(), { hour12: false }),
        kind: 'muho',
        text: tr('[muho-operator] 全局总控会话已就绪（cwd: {0}，完整 Operator CLI 权限）', op.cwd),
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
  operatorDefaults,
  creating = false,
  onSelectOperator,
  onCreateOperator,
  onUpdateOperator,
  onRestartOperator,
  onEnsureOperatorAlive,
  onDeleteOperator,
  onOpenOperatorSettings,
  onExpandToFull,
  onSwitchToDrawer,
  onCloseDrawer,
  glossaryEnabled = true,
  glossaryTrigger = 'meta',
  glossaryContextLines = 8,
  onCaptureGlossaryTerm,
}) => {
  const [configModalOpId, setConfigModalOpId] = useState<string | null>(null);
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [recoveringOpId, setRecoveringOpId] = useState<string | null>(null);
  const [recoverIssueByOp, setRecoverIssueByOp] = useState<
    Record<string, { status: string; error?: string }>
  >({});
  const [savingConfig, setSavingConfig] = useState(false);
  const [injectedHint, setInjectedHint] = useState(false);
  const [opTabMenu, setOpTabMenu] = useState<{ opId: string; x: number; y: number } | null>(null);

  // Compact per-session edit modal draft
  const [editTitle, setEditTitle] = useState('');
  const [editClient, setEditClient] = useState<HarnessClient | 'terminal'>('codex');
  const [editModel, setEditModel] = useState('');
  const [editEffort, setEditEffort] = useState('');
  const [editCwd, setEditCwd] = useState('');

  const xtermRefs = useRef<Map<string, XtermCanvasHandle | null>>(new Map());
  const lastCheckedOpKeyRef = useRef<string | null>(null);
  const ensureOpFnRef = useRef(onEnsureOperatorAlive);
  ensureOpFnRef.current = onEnsureOperatorAlive;

  const activeOperator = useMemo(
    () => operators.find((o) => o.id === activeOperatorId) ?? operators[0] ?? null,
    [operators, activeOperatorId],
  );

  // Auto-check and recover lost non-shell Operator sessions when entering/switching to them
  useEffect(() => {
    if (!visible || !liveMode || !activeOperator || activeOperator.client === 'terminal') {
      if (!visible) {
        lastCheckedOpKeyRef.current = null;
      }
      return;
    }
    const ensureFn = ensureOpFnRef.current;
    if (!ensureFn) return;
    const checkKey = activeOperator.id;
    if (lastCheckedOpKeyRef.current === checkKey) return;
    lastCheckedOpKeyRef.current = checkKey;

    let cancelled = false;
    const knownLost =
      activeOperator.hcStatus === 'stopped' ||
      Boolean(activeOperator.agentLost) ||
      !activeOperator.hcAddress;
    if (knownLost) {
      setRecoveringOpId(activeOperator.id);
      setRecoverIssueByOp((prev) => {
        if (!(activeOperator.id in prev)) return prev;
        const next = { ...prev };
        delete next[activeOperator.id];
        return next;
      });
    }
    void ensureFn(activeOperator.id)
      .then((res) => {
        if (cancelled) return;
        if (res.status === 'circuit_open' || res.status === 'failed') {
          setRecoverIssueByOp((prev) => ({
            ...prev,
            [activeOperator.id]: { status: res.status, error: res.error },
          }));
        } else {
          setRecoverIssueByOp((prev) => {
            if (!(activeOperator.id in prev)) return prev;
            const next = { ...prev };
            delete next[activeOperator.id];
            return next;
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setRecoverIssueByOp((prev) => ({
          ...prev,
          [activeOperator.id]: {
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setRecoveringOpId((cur) => (cur === activeOperator.id ? null : cur));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [visible, liveMode, activeOperator?.id, activeOperator?.client]);

  const editingOperator = useMemo(
    () => (configModalOpId ? operators.find((o) => o.id === configModalOpId) ?? null : null),
    [operators, configModalOpId],
  );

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

  useEffect(() => {
    if (!configModalOpId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfigModalOpId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [configModalOpId]);

  const openSessionConfigModal = (op: OperatorSession) => {
    setEditTitle(op.title);
    setEditClient(op.client);
    setEditModel(op.model ?? '');
    setEditEffort(op.effort ?? '');
    setEditCwd(op.cwd);
    setConfigModalOpId(op.id);
  };

  const handleQuickSpawnDefault = async () => {
    await onCreateOperator({
      client: operatorDefaults.client,
      model: operatorDefaults.client === 'terminal' ? null : operatorDefaults.model,
      effort: operatorDefaults.client === 'terminal' ? null : operatorDefaults.effort,
      cwd: operatorDefaults.cwd,
      missionId: activeMission?.id,
    });
  };

  const handleSubmitConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOperator) return;
    setSavingConfig(true);
    try {
      await onUpdateOperator(editingOperator.id, {
        title: editTitle.trim() || editingOperator.title,
        client: editClient,
        model: editClient === 'terminal' ? null : editModel.trim() || null,
        effort: editClient === 'terminal' ? null : editEffort.trim() || null,
        cwd: editCwd.trim() || muhoHome,
      });
      setConfigModalOpId(null);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRestart = async (id: string, options?: { fresh?: boolean }) => {
    setRestartingId(id);
    setRecoverIssueByOp((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      await onRestartOperator(id, options);
    } finally {
      setRestartingId(null);
    }
  };

  const handleInjectMissionContext = () => {
    if (!activeOperator || !activeMission) return;
    const handle = xtermRefs.current.get(activeOperator.id);
    const snippet = tr('针对当前 Mission "{0}" ({1})：', activeMission.id, activeMission.name);
    if (handle?.sendRaw(snippet)) {
      handle.focus();
      setInjectedHint(true);
      window.setTimeout(() => setInjectedHint(false), 1600);
    }
  };

  const activeMeta = activeOperator ? HARNESS_META[activeOperator.client] : null;
  const defaultMeta = HARNESS_META[operatorDefaults.client] ?? HARNESS_META.codex;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas">
      {/* Top Tab Strip (40px, aligned with Herdr / Topology tab strip) */}
      <div
        data-tauri-drag-region
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-rail/60 px-2 select-none"
      >
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          <div className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold text-primary">
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            <span>Muho Bot</span>
          </div>

          {operators.length > 0 && (
            <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5 shrink-0" />
          )}

          {/* Multi-session Operator Tabs */}
          {operators.map((op) => {
            const isActive = activeOperator?.id === op.id;
            const meta = HARNESS_META[op.client] ?? HARNESS_META.codex;
            return (
              <div
                key={op.id}
                onClick={() => onSelectOperator(op.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpTabMenu({ opId: op.id, x: e.clientX, y: e.clientY });
                }}
                title={tr('{0} · {1} ({2}) — 右键打开操作菜单', op.title, meta.label, op.hcStatus)}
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
                  title={tr('关闭并移除该总控会话')}
                  className={`ml-0.5 flex h-4 w-4 items-center justify-center rounded text-muted hover:bg-elevated hover:text-primary transition-opacity cursor-pointer ${
                    isActive ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover:opacity-80'
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          {/* "+" 1-Click New Operator Session using unified Settings -> 总控 defaults */}
          <button
            type="button"
            onClick={() => void handleQuickSpawnDefault()}
            disabled={creating}
            title={tr('新建总控会话（默认 {0}{1}，可在设置→总控调整）', defaultMeta.label, operatorDefaults.model ? ` · ${operatorDefaults.model}` : '')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right actions: Settings, Full <-> Drawer & Close */}
        <div className="flex items-center gap-1 shrink-0">
          {onOpenOperatorSettings && (
            <button
              type="button"
              onClick={onOpenOperatorSettings}
              title={tr('总控默认设置（Harness / 模型 / 目录）')}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          )}
          {mode === 'drawer' && onExpandToFull && (
            <button
              type="button"
              onClick={onExpandToFull}
              title={tr('全屏打开 Muho Bot')}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          {mode === 'full' && onSwitchToDrawer && (
            <button
              type="button"
              onClick={onSwitchToDrawer}
              title={tr('切换为右侧分屏（边对话边看拓扑）')}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-secondary hover:text-primary hover:bg-elevated transition-colors cursor-pointer"
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span>{tr('分屏看拓扑')}</span>
            </button>
          )}
          {mode === 'drawer' && onCloseDrawer && (
            <button
              type="button"
              onClick={onCloseDrawer}
              title={tr('收起总控抽屉 (⌘J)')}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Custom Operator Tab Right-Click Context Menu */}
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
                void handleRestart(targetOp.id, { fresh: false });
              }}
              title={
                targetOp.client !== 'terminal'
                  ? tr('重启终端并重载环境，自动恢复当前会话')
                  : tr('重启终端并重载环境')
              }
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw
                className={`h-3.5 w-3.5 shrink-0 text-emerald-500 ${restartingId === targetOp.id ? 'animate-spin' : ''}`}
              />
              <span className="whitespace-nowrap">
                {targetOp.client !== 'terminal' ? tr('重启并恢复会话') : tr('重启终端')}
              </span>
            </button>
            {targetOp.client !== 'terminal' && (
              <button
                type="button"
                disabled={restartingId === targetOp.id}
                onClick={() => {
                  setOpTabMenu(null);
                  void handleRestart(targetOp.id, { fresh: true });
                }}
                title={tr('清空当前 Session ID 并重启终端新建会话')}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span className="whitespace-nowrap">{tr('重启并新建会话')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpTabMenu(null);
                onSelectOperator(targetOp.id);
                openSessionConfigModal(targetOp);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">{tr('会话配置')}</span>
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
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">{tr('关闭会话')}</span>
            </button>
          </div>
        );
      })()}

      {/* Active Operator Session Control Strip */}
      {activeOperator && activeMeta && (
        <div className="@container/op-bar flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-surface/60 px-3 text-[12px] select-none">
          <div className="flex flex-1 items-center gap-2 min-w-0 overflow-hidden">
            <button
              type="button"
              onClick={() => openSessionConfigModal(activeOperator)}
              title={tr('点击调整当前会话的 Harness / 模型 / Effort 或目录')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 hover:bg-elevated transition-colors cursor-pointer shrink-0"
            >
              <span className={activeMeta.color}>{activeMeta.icon}</span>
              <span className="font-medium text-primary">{activeMeta.label}</span>
              {activeOperator.model && (
                <span className="font-mono-code text-[11px] text-secondary truncate max-w-[140px]">
                  {activeOperator.model}
                </span>
              )}
              {activeOperator.effort && (
                <span className="hidden @[400px]/op-bar:inline rounded bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
                  {activeOperator.effort}
                </span>
              )}
            </button>

            <span
              className="hidden @[460px]/op-bar:inline-flex items-center gap-1 text-[11px] text-muted font-mono-code truncate min-w-0"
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
                title={tr('将当前 Mission ({0}) 前缀填入输入框，不自动回车', activeMission.id)}
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md border border-hairline bg-surface px-2 text-[11px] font-medium text-secondary hover:text-primary hover:bg-elevated transition-colors cursor-pointer"
              >
                {injectedHint ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    <span>{tr('已填入')}</span>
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
              onClick={() => openSessionConfigModal(activeOperator)}
              title={tr('调整当前会话配置')}
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void handleRestart(activeOperator.id)}
              disabled={restartingId === activeOperator.id}
              title={tr('重启当前总控终端（重载 .zshrc）')}
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RotateCcw
                className={`h-3.5 w-3.5 ${restartingId === activeOperator.id ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </div>
      )}

      {/* Empty State when no Operator sessions exist */}
      {operators.length === 0 && (
        <div className="flex flex-1 min-h-0 flex-col items-center justify-center px-6 py-8 text-center select-none">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-hairline bg-rail text-accent">
            <Sparkles className="h-5 w-5" />
          </div>
          <h3 className="mt-4 text-[15.5px] font-semibold text-primary">{tr('Muho Bot（全局总管）')}</h3>
          <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-secondary">
            {tr('在所有 Mission 之上直接运行 Agent，具备完整')}{' '}
            <span className="font-mono-code text-[12px] text-primary">muho</span> {tr('CLI 总控权限——新建 Mission、派生节点、管理看板与跨节点协作一步到位。')}
          </p>

          <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-hairline bg-rail/70 px-3 py-1 text-[11.5px] text-secondary">
            <span className={defaultMeta.color}>{defaultMeta.icon}</span>
            <span>{tr('默认：')}{defaultMeta.label}</span>
            {operatorDefaults.model && (
              <span className="font-mono-code text-[11px] text-muted">
                · {operatorDefaults.model}
              </span>
            )}
            {operatorDefaults.effort && (
              <span className="font-mono-code text-[10.5px] text-muted">
                ({operatorDefaults.effort})
              </span>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleQuickSpawnDefault()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {creating ? tr('启动中...') : tr('启动 {0} 总控', defaultMeta.label)}
            </button>
            {onOpenOperatorSettings && (
              <button
                type="button"
                onClick={onOpenOperatorSettings}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-strong bg-surface px-3.5 text-[13px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
              >
                <Settings className="h-3.5 w-3.5" />
                {tr('总控设置')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Persistent mounted Operator terminal tabs */}
      {operators.map((op) => {
        const isCurrent = activeOperator?.id === op.id;
        const isTabVisible = visible && isCurrent;
        const isRecoveringThis = recoveringOpId === op.id || restartingId === op.id;
        const recoverIssue = recoverIssueByOp[op.id];
        const isStopped = op.hcStatus === 'stopped' || Boolean(op.agentLost) || !op.hcAddress;
        const liveWsUrl =
          liveMode && isTabVisible && !isStopped && !isRecoveringThis
            ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/operators/${encodeURIComponent(op.id)}/terminal`
            : undefined;
        const syntheticNode = buildSyntheticNode(op);

        return (
          <div
            key={op.id}
            className={isCurrent ? 'relative flex flex-1 min-h-0 flex-col' : 'hidden'}
          >
            {isRecoveringThis && liveMode ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
                <RotateCcw className="h-5 w-5 animate-spin text-emerald-500" />
                <div className="text-[13.5px] font-medium text-primary">
                  {tr('正在自动恢复总控会话（')}{op.title}）…
                </div>
                <p className="text-[12px] text-secondary max-w-sm">
                  {op.agentLostReason === 'shell_fallback'
                    ? tr('检测到终端已回退至裸 Shell（可能由重启导致），正在重建环境并恢复上下文')
                    : op.sessionId
                      ? tr('正在按原会话 {0} 恢复进程', op.sessionId)
                      : tr('正在重新拉起总控进程')}
                </p>
              </div>
            ) : isStopped && liveMode ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <div className="text-[13.5px] font-medium text-primary">
                  {tr('该总控终端当前未运行（')}{op.title}）
                </div>
                <p className="text-[12px] text-secondary max-w-sm">
                  {recoverIssue?.status === 'circuit_open'
                    ? tr('自动恢复已暂停（连续退出）：{0}', recoverIssue.error ?? tr('请手动重试或全新启动'))
                    : recoverIssue?.status === 'failed'
                      ? tr('自动恢复失败：{0}', recoverIssue.error ?? tr('请手动重试'))
                      : op.agentLostReason === 'shell_fallback'
                        ? tr('Agent 进程已退回裸终端（可能由重启导致），点击下方按钮即可恢复会话。')
                        : tr('进程已退出或被关闭，点击下方按钮即可按当前配置重新拉起。')}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRestart(op.id, { fresh: false })}
                    disabled={restartingId === op.id}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                  >
                    <RotateCcw
                      className={`h-3.5 w-3.5 ${restartingId === op.id ? 'animate-spin' : ''}`}
                    />
                    {restartingId === op.id
                      ? tr('启动中...')
                      : op.client !== 'terminal' && op.sessionId
                        ? tr('恢复上次会话')
                        : tr('重新启动')}
                  </button>
                  {op.client !== 'terminal' && (
                    <button
                      type="button"
                      onClick={() => void handleRestart(op.id, { fresh: true })}
                      disabled={restartingId === op.id}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-strong bg-surface px-3 text-[12px] font-medium text-primary hover:bg-elevated disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {tr('全新启动')}
                    </button>
                  )}
                </div>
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
                  glossaryEnabled={glossaryEnabled}
                  glossaryTrigger={glossaryTrigger}
                  glossaryContextLines={glossaryContextLines}
                  onCaptureGlossaryTerm={onCaptureGlossaryTerm}
                />
              </div>
            )}
          </div>
        );
      })}

      {/* Compact Centered Modal for tweaking the active Operator session (max-w-md, no backdrop dismiss) */}
      {editingOperator && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4">
          <form
            onSubmit={handleSubmitConfig}
            className="w-full max-w-[440px] rounded-2xl border border-strong bg-surface shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="text-[14.5px] font-semibold text-primary truncate">
                  {tr('调整总控会话：')}{editingOperator.title}
                </h3>
                <p className="text-[11.5px] text-muted mt-0.5">
                  {tr('变更 Harness、模型或目录将自动重启该终端')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigModalOpId(null)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-3.5">
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  {tr('会话名称')}
                </label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-[12.5px] text-primary focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  Harness
                </label>
                <Select
                  size="sm"
                  value={editClient}
                  onChange={(val) => {
                    const next = val as HarnessClient | 'terminal';
                    setEditClient(next);
                    if (next !== editingOperator.client) {
                      setEditModel('');
                      setEditEffort('');
                    }
                  }}
                  options={HARNESS_OPTIONS}
                />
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

              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  {tr('工作目录')}
                </label>
                <input
                  type="text"
                  value={editCwd}
                  onChange={(e) => setEditCwd(e.target.value)}
                  placeholder={muhoHome}
                  className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono-code text-[11.5px] text-primary focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-hairline bg-rail/40 px-5 py-3">
              {onOpenOperatorSettings ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfigModalOpId(null);
                    onOpenOperatorSettings();
                  }}
                  className="inline-flex items-center gap-1 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span>{tr('全局默认设置')}</span>
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const targetId = editingOperator.id;
                    setConfigModalOpId(null);
                    void onDeleteOperator(targetId);
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{tr('删除')}</span>
                </button>
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  {savingConfig ? tr('应用中…') : tr('保存并生效')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
