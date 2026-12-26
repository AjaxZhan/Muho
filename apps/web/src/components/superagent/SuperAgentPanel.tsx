import { type MessageKey, tr } from '../../i18n';
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  MessageSquarePlus,
  Bot,
  Cpu,
  Loader2,
  Maximize2,
  MessageSquareText,
  PanelRight,
  Play,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import {
  BotTask,
  GlobalLiveAttentionItem,
  GlossaryTriggerModifier,
  HarnessClient,
  Mission,
  MuhoNode,
  NodeStatus,
  SuperAgentConfig,
  SuperAgentEntry,
  SuperAgentHcStatus,
  SuperAgentMention,
  SuperAgentRuntimeState,
  TerminalTermCapture,
  ThemeId,
} from '../../types/muho';
import { ModelEffortFields } from '../ModelEffortPicker';
import { Select } from '../Select';
import { StatusDot } from '../StatusBadge';
import { XtermCanvas } from '../XtermCanvas';
import { LiveAttentionBar } from './LiveAttentionBar';
import { MentionComposer } from './MentionComposer';
import { SuperAgentStream } from './SuperAgentStream';

export interface SuperAgentPanelProps {
  mode: 'full' | 'sidebar';
  visible: boolean;
  liveMode: boolean;
  theme: ThemeId;
  state: SuperAgentRuntimeState;
  entries: SuperAgentEntry[];
  tasks?: BotTask[];
  onOpenCard?: (task: BotTask) => void;
  replyTo?: SuperAgentEntry;
  onReplyChange?: (entryId: string | null) => void;
  attentionItems: GlobalLiveAttentionItem[];
  missions: Mission[];
  focusMission: Mission | null;
  focusNode: MuhoNode | null;
  sending?: boolean;
  cancellingMessageId?: string | null;
  backendMissing?: boolean;
  restartingServer?: boolean;
  onRestartServer?: () => Promise<void> | void;
  onSendMessage: (params: {
    replyToId?: string | null;
    text: string;
    mentions: SuperAgentMention[];
    focusMissionId: string | null;
    focusNodeId: string | null;
  }) => Promise<boolean | void> | boolean | void;
  onCancelMessage?: (messageId: string, missionId?: string) => Promise<void> | void;
  onUpdateConfig: (
    patch: Partial<SuperAgentConfig> & { restart?: boolean },
  ) => Promise<void> | void;
  onRotateMemory: () => Promise<void> | void;
  onRestart: (options?: { fresh?: boolean }) => Promise<void> | void;
  onControl?: (action: 'stop' | 'resume') => Promise<void>;
  onEnsureAlive?: () => Promise<{ ok: boolean; status: string; error?: string }>;
  onResolveAttentionItem: (
    item: GlobalLiveAttentionItem,
    replyText: string,
    deliver: boolean,
  ) => Promise<void> | void;
  onMarkAllAttentionRead?: (items: GlobalLiveAttentionItem[]) => Promise<void> | void;
  onJumpToNode?: (missionId: string, nodeId: string | null) => void;
  onOpenSettings?: () => void;
  onExpandToFull?: () => void;
  onSwitchToSidebar?: () => void;
  onCloseSidebar?: () => void;
  glossaryEnabled?: boolean;
  glossaryTrigger?: GlossaryTriggerModifier;
  glossaryContextLines?: number;
  onCaptureGlossaryTerm?: (capture: TerminalTermCapture) => void;
}

const SUPERAGENT_HARNESS_OPTIONS: Array<{
  value: HarnessClient;
  label: string;
  meta: string;
}> = [
  { value: 'codex', label: 'Codex CLI', meta: '--yolo' },
  { value: 'claude', label: 'Claude Code', meta: '--dangerously-skip-permissions' },
  { value: 'agy', label: 'Antigravity (AGY)', meta: '--dangerously-skip-permissions' },
  { value: 'kimi', label: 'Kimi Code', meta: '--auto' },
  { value: 'pi', label: 'Pi Agent', get meta() { return tr('原生免审批'); } },
  { value: 'opencode', label: 'OpenCode', meta: 'allow' },
];

const HARNESS_META: Record<
  HarnessClient,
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
};

function mapSuperAgentStatusToDot(status: SuperAgentHcStatus): NodeStatus {
  if (status === 'stopped') return 'disconnected';
  if (status === 'error') return 'blocked';
  return status;
}

function buildSyntheticSuperAgentNode(state: SuperAgentRuntimeState): MuhoNode {
  return {
    id: '_superagent',
    name: 'SuperAgent',
    description: 'Muho Global SuperAgent Router',
    parent: null,
    hc: {
      machine: 'local',
      space: state.hc_space,
      tag: state.hc_tag,
      paneId: state.hc_address,
    },
    workspace: {
      path: state.cwd,
      effectivePath: state.cwd,
      isolation: 'none',
      description: 'SuperAgent Router workspace',
    },
    agent: {
      client: state.client,
      sessionId: state.session_id ?? 'pending',
      role: 'Muho Global SuperAgent Router',
      config: {
        ...(state.model ? { model: state.model } : {}),
        ...(state.effort ? { effort: state.effort } : {}),
      },
    },
    status: mapSuperAgentStatusToDot(state.hc_status),
    reconcileState: state.hc_status === 'stopped' ? 'stopped' : 'synced',
    queuedMessages: [],
    terminalLines: [
      {
        id: 'sa-init',
        time: '00:00:00',
        kind: 'muho',
        text: tr('[muho-superagent] 全局总控路由终端 ({0})', state.cwd),
      },
    ],
    sessionMirror: [],
  };
}

export const SuperAgentPanel: React.FC<SuperAgentPanelProps> = ({
  mode,
  visible,
  liveMode,
  theme,
  state,
  entries,
  tasks = [],
  onOpenCard,
  replyTo,
  onReplyChange,
  attentionItems,
  missions,
  focusMission,
  focusNode,
  sending = false,
  cancellingMessageId = null,
  backendMissing = false,
  restartingServer = false,
  onRestartServer,
  onSendMessage,
  onCancelMessage,
  onUpdateConfig,
  onRotateMemory,
  onRestart,
  onControl,
  onEnsureAlive,
  onResolveAttentionItem,
  onMarkAllAttentionRead,
  onJumpToNode,
  onOpenSettings,
  onExpandToFull,
  onSwitchToSidebar,
  onCloseSidebar,
  glossaryEnabled = true,
  glossaryTrigger = 'meta',
  glossaryContextLines = 8,
  onCaptureGlossaryTerm,
}) => {
  const isCompact = mode === 'sidebar';
  const composerMission = replyTo
    ? missions.find((mission) => mission.id === replyTo.focus_mission_id) ?? null
    : focusMission;
  const composerNode = replyTo
    ? composerMission?.nodes.find((node) => node.id === replyTo.focus_node_id) ?? null
    : focusNode;
  const [showRawTerminal, setShowRawTerminal] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [controlling, setControlling] = useState(false);
  const paused = Boolean(state.pause_id);
  const canResume = paused && !state.hc_address;
  const controlBot = async () => {
    if (controlling || !onControl) return;
    setControlling(true);
    try {
      await onControl(canResume ? 'resume' : 'stop');
    } finally {
      setControlling(false);
    }
  };

  useEffect(() => {
    if (paused) setShowRawTerminal(false);
  }, [paused]);
  const [savingConfig, setSavingConfig] = useState(false);
  const [dismissedStaleKey, setDismissedStaleKey] = useState<string | null>(null);
  const [prefillRequest, setPrefillRequest] = useState<{
    text: string;
    nonce: number;
  } | null>(null);

  // Config modal drafts
  const [draftClient, setDraftClient] = useState<HarnessClient>(state.client);
  const [draftModel, setDraftModel] = useState<string>(state.model ?? '');
  const [draftEffort, setDraftEffort] = useState<string>(state.effort ?? '');
  const [draftAutoRotate, setDraftAutoRotate] = useState<number>(state.auto_rotate_turns);
  const [draftCallbacks, setDraftCallbacks] = useState<boolean>(state.proactive_callbacks);

  // When switching into raw terminal mode while stopped in liveMode, ensure process is alive
  useEffect(() => {
    if (paused || !visible || !liveMode || !showRawTerminal || !onEnsureAlive) return;
    if (state.hc_status === 'stopped' || state.agent_lost || !state.hc_address) {
      void onEnsureAlive();
    }
  }, [
    paused,
    visible,
    liveMode,
    showRawTerminal,
    state.hc_status,
    state.agent_lost,
    state.hc_address,
    onEnsureAlive,
  ]);

  useEffect(() => {
    if (!configOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfigOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [configOpen]);

  const openConfigModal = () => {
    setDraftClient(state.client);
    setDraftModel(state.model ?? '');
    setDraftEffort(state.effort ?? '');
    setDraftAutoRotate(state.auto_rotate_turns);
    setDraftCallbacks(state.proactive_callbacks);
    setConfigOpen(true);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const clientOrModelChanged =
        draftClient !== state.client ||
        (draftModel.trim() || null) !== state.model ||
        (draftEffort.trim() || null) !== state.effort;
      await onUpdateConfig({
        client: draftClient,
        model: draftModel.trim() || undefined,
        effort: draftEffort.trim() || undefined,
        auto_rotate_turns: Math.min(200, Math.max(10, Number(draftAutoRotate) || 40)),
        proactive_callbacks: draftCallbacks,
        restart: clientOrModelChanged && state.hc_status !== 'stopped',
      });
      setConfigOpen(false);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRotate = async () => {
    if (rotating) return;
    setRotating(true);
    try {
      await onRotateMemory();
    } finally {
      setRotating(false);
    }
  };

  const handleRestart = async (fresh = false) => {
    if (restarting) return;
    setRestarting(true);
    try {
      await onRestart({ fresh });
    } finally {
      setRestarting(false);
    }
  };

  const triggerPrefill = (text: string) => {
    onReplyChange?.(null);
    if (showRawTerminal) {
      setShowRawTerminal(false);
    }
    setPrefillRequest({ text, nonce: Date.now() + Math.random() });
  };

  const handleDelegateAttention = (item: GlobalLiveAttentionItem) => {
    const targetRef = item.nodeId
      ? focusMission?.id === item.missionId
        ? `@${item.nodeId}`
        : `@${item.missionId}/${item.nodeId}`
      : `Mission ${item.missionId}`;
    const summary = item.summary || item.question || item.title;
    triggerPrefill(
      tr('请先静默查看 {0} 的最新会话与状态（{1}），帮我判断原因并给出处理建议。', targetRef, summary),
    );
  };

  const harnessMeta = HARNESS_META[state.client] ?? HARNESS_META.codex;
  const syntheticNode = useMemo(() => buildSyntheticSuperAgentNode(state), [state]);
  const isProcessReady =
    state.hc_status !== 'stopped' && !state.agent_lost && Boolean(state.hc_address);
  const rawWsUrl =
    liveMode && visible && showRawTerminal && isProcessReady && typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/superagent/terminal`
      : undefined;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas">
      {/* Top Bar (48px aligned calm header) */}
      <div
        data-tauri-drag-region={mode === 'full' ? true : undefined}
        className="muho-toolbar flex h-11 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-canvas px-4 select-none"
      >
        <div className="flex min-w-0 items-center gap-2">
          <div className="inline-flex shrink-0 items-center gap-2 text-[14px] font-semibold tracking-tight text-primary">
            <span>Muho Bot</span>
            <StatusDot
              status={mapSuperAgentStatusToDot(state.hc_status)}
              size="sm"
              title={tr('运行状态: {0}', state.hc_status)}
            />
          </div>

          <button
            type="button"
            onClick={openConfigModal}
            title={tr('切换 Muho Bot 的 Harness、模型和自动换会话设置')}
            className="inline-flex h-6 min-w-0 items-center gap-1 rounded-full bg-elevated/70 px-2.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <span className={harnessMeta.color}>{harnessMeta.icon}</span>
            <span className="font-medium text-primary">{harnessMeta.label}</span>
            {state.model && !isCompact && (
              <span className="max-w-[120px] truncate font-mono-code text-[11px] text-muted">
                · {state.model}
              </span>
            )}
          </button>

          {state.active_tracks > 0 && (
            <span
              title={tr('当前正在静默追踪 {0} 个委派节点的收敛回调', state.active_tracks)}
              className="hidden sm:inline-flex items-center gap-1 rounded-full bg-sky-500/12 px-2 py-0.5 font-mono-code text-[10.5px] font-medium text-sky-700 dark:text-sky-300"
            >
              {tr('追踪')} {state.active_tracks}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {liveMode && onControl && state.pause_id !== undefined && (
            <button
              type="button"
              disabled={controlling}
              onClick={() => void controlBot()}
              title={canResume ? tr('用新会话恢复 Bot，继续处理排队消息') : tr('停止 Bot 当前进程并暂停自动唤醒。独立执行节点继续运行。')}
              aria-label={canResume ? tr('恢复 Bot') : tr('停止 Bot')}
              className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium cursor-pointer disabled:opacity-50 ${canResume
                ? 'text-primary hover:bg-elevated'
                : 'text-rose-700 hover:bg-rose-500/10 dark:text-rose-300'}`}
            >
              {controlling ? <Loader2 className="size-3.5 animate-spin" />
                : canResume ? <Play className="size-3.5" /> : <Square className="size-3 fill-current" />}
              {canResume ? tr('恢复') : paused ? tr('重试停止') : tr('停止')}
            </button>
          )}
          <button
            type="button"
            disabled={paused}
            onClick={() => setShowRawTerminal((v) => !v)}
            title={
              showRawTerminal
                ? tr('切回 Muho Bot 纯净对话流')
                : tr('查看底层 Harness 原始终端 (Escape Hatch)')
            }
            className={`inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
              showRawTerminal
                ? 'border border-strong bg-elevated text-primary'
                : 'text-secondary hover:bg-elevated hover:text-primary'
            }`}
          >
            {showRawTerminal ? (
              <>
                <MessageSquareText className="h-3.5 w-3.5" />
                {!isCompact && <span>{tr('对话流')}</span>}
              </>
            ) : (
              <>
                <TerminalIcon className="h-3.5 w-3.5" />
                {!isCompact && <span className="font-mono-code">&gt;_</span>}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={openConfigModal}
            title={tr('Muho Bot 路由配置')}
            className="flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          {mode === 'full' && onSwitchToSidebar && (
            <button
              type="button"
              onClick={onSwitchToSidebar}
              title={tr('停靠为右侧常驻栏 (⌘J)，边操作节点边协同')}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{tr('右侧常驻')}</span>
            </button>
          )}

          {mode === 'sidebar' && (
            <>
              {onExpandToFull && (
                <button
                  type="button"
                  onClick={onExpandToFull}
                  title={tr('展开到主视图 Muho Bot')}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              )}
              {onCloseSidebar && (
                <button
                  type="button"
                  onClick={onCloseSidebar}
                  title={tr('收起右侧栏 (⌘J)')}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Stale Harness Version Banner for SuperAgent */}
      {liveMode &&
        !backendMissing &&
        state.harness_version_stale &&
        state.harness_version &&
        state.installed_harness_version &&
        dismissedStaleKey !==
          `${state.client}:${state.harness_version}:${state.installed_harness_version}` && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-900 dark:text-amber-200">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <ArrowUpCircle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="leading-snug">
                {tr('Muho Bot 当前运行旧版')} <strong>{harnessMeta.label}</strong>（
                <code className="font-mono-code text-[10.5px]">v{state.harness_version}</code>
                {tr('），本机已安装')}{' '}
                <code className="font-mono-code text-[10.5px]">
                  v{state.installed_harness_version}
                </code>
                。
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={restarting}
                onClick={async () => {
                  setRestarting(true);
                  try {
                    await onRestart({ fresh: false });
                  } finally {
                    setRestarting(false);
                  }
                }}
                className="inline-flex h-6.5 items-center gap-1 rounded-md bg-accent px-2 text-[11px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
              >
                <RotateCcw className={`h-3 w-3 ${restarting ? 'animate-spin' : ''}`} />
                <span>{restarting ? tr('刷新中…') : tr('刷新会话')}</span>
              </button>
              <button
                type="button"
                title={tr('暂不提示')}
                onClick={() =>
                  setDismissedStaleKey(
                    `${state.client}:${state.harness_version}:${state.installed_harness_version}`,
                  )
                }
                className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-amber-700/80 dark:text-amber-300/80 hover:bg-amber-500/15 transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Actionable Banner when Frontend is updated ahead of an un-restarted Muho Server (HTTP 404) */}
      {liveMode && backendMissing && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/12 px-3 py-2 text-[11.5px] text-amber-900 dark:text-amber-200">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="leading-snug">
              {tr('当前连接的后台 Muho Server 进程尚未加载 Muho Bot 新接口（404）。重启 Server 即可热加载，运行中的节点终端不会中断。')}
            </span>
          </div>
          {onRestartServer && (
            <button
              type="button"
              disabled={restartingServer}
              onClick={() => void onRestartServer()}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              <RotateCcw className={`h-3 w-3 ${restartingServer ? 'animate-spin' : ''}`} />
              <span>{restartingServer ? tr('正在重启 Server…') : tr('一键重启 Server 启用')}</span>
            </button>
          )}
        </div>
      )}

      {paused && (
        <div role="status" className="border-b border-hairline bg-rail px-4 py-2 text-xs text-secondary">
          {canResume ? tr('Bot 已停止。已派出的节点可在各自终端中断。') : tr('自动唤醒已暂停，进程退出待核实。')}
          {Boolean(state.queued_prompts) && tr(' 恢复后处理 {0} 条排队消息和回调。', state.queued_prompts)}
        </div>
      )}

      {/* Cross-Mission Live Attention Stack (auto-resolves transient blocked items) */}
      <LiveAttentionBar
        items={attentionItems}
        compact={isCompact}
        onResolveItem={onResolveAttentionItem}
        onMarkAllRead={onMarkAllAttentionRead}
        onJumpToNode={onJumpToNode}
        onDelegateToSuperAgent={handleDelegateAttention}
      />

      {/* Main Content: Either Bot Chat Thread OR Raw PTY Escape Hatch */}
      {showRawTerminal ? (
        <div className="flex min-h-0 flex-1 flex-col bg-terminal">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-black/30 px-3 py-1.5 text-[11px] text-zinc-300">
            <span className="truncate font-mono-code">
              {tr('底层路由终端 ·')} {state.hc_space}/{state.hc_tag} ({state.hc_status})
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={rotating || restarting || paused || !['idle', 'done'].includes(state.hc_status)}
                onClick={() => void handleRotate()}
                title={tr('空闲时切换到新会话，保留对话历史和任务')}
                className="inline-flex h-6 items-center gap-1 rounded border border-white/15 bg-white/5 px-2 text-[10.5px] text-white hover:bg-white/10 disabled:opacity-50"
              >
                {rotating ? <Loader2 className="size-3 animate-spin" /> : <MessageSquarePlus className="size-3" />}
                {tr('新开会话')}
              </button>
              <button
                type="button"
                disabled={restarting || rotating || paused}
                onClick={() => void handleRestart(false)}
                className="inline-flex h-6 items-center gap-1 rounded border border-white/15 bg-white/5 px-2 text-[10.5px] text-zinc-200 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RotateCcw className={`h-3 w-3 ${restarting ? 'animate-spin' : ''}`} />
                <span>{tr('重启进程')}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowRawTerminal(false)}
                className="inline-flex h-6 items-center gap-1 rounded bg-white/15 px-2 text-[10.5px] font-medium text-white hover:bg-white/25 transition-colors cursor-pointer"
              >
                <span>{tr('返回对话流')}</span>
              </button>
            </div>
          </div>

          {/* CRITICAL: Mount XtermCanvas ONLY when visible && showRawTerminal */}
          {visible ? (
            liveMode && !isProcessReady ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-zinc-300">
                <p className="text-[12.5px]">
                  {tr('Muho Bot 底层进程当前处于休眠态（发送首条消息或点击下方按钮即刻唤醒）。')}
                </p>
                <button
                  type="button"
                  disabled={restarting}
                  onClick={() => void handleRestart(false)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3.5 text-[12px] font-medium text-zinc-900 hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  <RotateCcw className={`h-3.5 w-3.5 ${restarting ? 'animate-spin' : ''}`} />
                  <span>{restarting ? tr('唤醒中…') : tr('立即唤醒终端')}</span>
                </button>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <XtermCanvas
                  node={syntheticNode}
                  theme={theme}
                  visible={visible && showRawTerminal}
                  liveWsUrl={rawWsUrl}
                  bannerSubtitle={`Muho SuperAgent Router (${state.hc_space}/${state.hc_tag})`}
                  onSubmitInput={() => {}}
                  glossaryEnabled={glossaryEnabled}
                  glossaryTrigger={glossaryTrigger}
                  glossaryContextLines={glossaryContextLines}
                  onCaptureGlossaryTerm={onCaptureGlossaryTerm}
                />
              </div>
            )
          ) : null}
        </div>
      ) : (
        <>
          <TaskList tasks={tasks} missions={missions} onReplyChange={onReplyChange}
            onOpenCard={onOpenCard} onJumpToNode={onJumpToNode} onCancelMessage={onCancelMessage} />
          <SuperAgentStream
            entries={entries}
            hcStatus={state.hc_status}
            compact={isCompact}
            missions={missions}
            focusMission={focusMission}
            focusNode={focusNode}
            cancellingMessageId={cancellingMessageId}
            onCancelMessage={onCancelMessage}
            onJumpToNode={onJumpToNode}
            onSelectStarterPrompt={triggerPrefill}
            onReply={sending ? undefined : onReplyChange}
          />
          <MentionComposer
            missions={missions}
            disabled={paused}
            focusMission={composerMission}
            focusNode={composerNode}
            replyTo={replyTo}
            onClearReply={() => onReplyChange?.(null)}
            sending={sending}
            compact={isCompact}
            prefillRequest={prefillRequest}
            onSend={onSendMessage}
          />
        </>
      )}

      {/* SuperAgent Config Modal */}
      {configOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]">
          <form
            onSubmit={(e) => void handleSaveConfig(e)}
            className="w-full max-w-[440px] overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="truncate text-[14.5px] font-semibold text-primary">
                  {tr('Muho Bot 全局路由配置')}
                </h3>
                <p className="mt-0.5 text-[11.5px] text-muted">
                  {tr('复用本地 CLI Harness 驱动，变更模型将平滑重启底层进程')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 px-5 py-4">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-secondary">
                  {tr('底层 Harness')}
                </label>
                <Select
                  size="sm"
                  value={draftClient}
                  onChange={(val) => {
                    const next = val as HarnessClient;
                    setDraftClient(next);
                    if (next !== state.client) {
                      setDraftModel('');
                      setDraftEffort('');
                    }
                  }}
                  options={SUPERAGENT_HARNESS_OPTIONS}
                />
              </div>

              <ModelEffortFields
                client={draftClient}
                model={draftModel}
                effort={draftEffort}
                liveMode={liveMode}
                size="sm"
                onChangeModel={setDraftModel}
                onChangeEffort={setDraftEffort}
              />

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-secondary">
                    {tr('自动换会话间隔（轮）')}
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={200}
                    value={draftAutoRotate}
                    onChange={(e) => setDraftAutoRotate(Number(e.target.value) || 40)}
                    className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono-code text-[12px] text-primary focus:border-accent focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-muted">
                    {tr('当前已对话')} {state.epoch_turns} {tr('轮。达到设定轮数后，Bot 会在空闲时自动接续。')}
                  </p>
                </div>
                <div className="flex flex-col justify-end">
                  <label className="inline-flex h-8 items-center gap-2 text-[12px] text-primary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={draftCallbacks}
                      onChange={(e) => setDraftCallbacks(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-hairline accent-[var(--accent)]"
                    />
                    <span>{tr('委派收敛主动汇报')}</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-hairline bg-rail/40 px-5 py-3">
              {onOpenSettings ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfigOpen(false);
                    onOpenSettings();
                  }}
                  className="inline-flex items-center gap-1 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span>{tr('打开系统设置页')}</span>
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfigOpen(false)}
                  className="inline-flex h-8 items-center rounded-lg border border-hairline bg-surface px-3 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  {tr('取消')}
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

const taskLabels: Record<string, MessageKey> = {
  preparing: '准备中', pending: '排队中', queued: '排队中', delivering: '投递中',
  running: '执行中', review: '待验收', held: '已接管', blocked: '待确认',
  unconfirmed: '待核实', returned: '已退回', cancelled: '已撤回', missing: '待补交', verified: '已验收',
};

export function TaskList({
  tasks = [], missions, onOpenCard, onReplyChange, onJumpToNode, onCancelMessage,
}: Pick<SuperAgentPanelProps, 'tasks' | 'missions' | 'onOpenCard' | 'onReplyChange' |
    'onJumpToNode' | 'onCancelMessage'>) {
  const [filter,setFilter] = useState('全部');
  if (!tasks.length) return null;
  const groups = tasks.map(task => {
    let group = '进行中';
    if (task.status === 'verified') group = '近期完成';
    if (task.status === 'cancelled') group = '已撤回';
    if (['held','blocked','unconfirmed'].includes(task.status)) group = '待我决定';
    return { task, group };
  });
  const button = 'rounded px-1.5 py-1 hover:bg-surface-hover hover:text-primary cursor-pointer';
  return (
    <details className="shrink-0 border-b border-hairline bg-surface text-xs text-secondary">
      <summary className="cursor-pointer px-4 py-2 font-medium text-primary">
        {tr('我的任务 ·')} {tasks.length}
        {groups.some(item => item.group === '待我决定') && <span className="ml-2 text-amber-600">{tr('待我决定')}</span>}
      </summary>
      <div className="flex flex-wrap gap-1 px-2 pb-1">
        {(['全部','进行中','待我决定','近期完成','已撤回'] as const).map(name => (
          <button key={name} type="button" aria-pressed={filter === name} onClick={() => setFilter(name)}
            className={button + (filter === name ? ' bg-surface-hover font-semibold text-primary' : '')}>
            {tr(name)}
          </button>
        ))}
      </div>
      <div className="max-h-[30vh] overflow-y-auto">
        {groups.filter(({group}) => filter === '全部' || filter === group).map(({task}) => {
          const mission = missions.find(m => m.id === task.missionId);
          return <article key={task.roundId} className="border-t border-hairline px-4 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <strong className="break-words font-medium text-primary">{task.goal}</strong>
              <span className="shrink-0">{tr(taskLabels[task.status] ?? '待核实')}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span>{mission?.name ?? task.missionId}</span>
              {mission && <button type="button" className={button} onClick={() => onOpenCard?.(task)}>{task.cardId}</button>}
              {mission?.nodes.some(n => n.id === task.targetNode) &&
                <button type="button" className={button} onClick={() => onJumpToNode?.(task.missionId,task.targetNode)}>{tr('终端 ·')} {task.targetNode}</button>}
              {task.receipt && <button type="button" className={button} onClick={() => onReplyChange?.(task.receipt!)}>{tr('继续')}</button>}
              {task.messageId && task.canCancel &&
                <button type="button" className={button} onClick={() => void onCancelMessage?.(task.messageId!,task.missionId)}>{tr('撤回')}</button>}
            </div>
            {!!task.pending?.length && <p className="text-amber-600">{tr('已收到补充，待核对')}</p>}
            {!!task.missing?.length && <p className="break-all">{tr('文件待补交 ·')} {task.missing.join(tr('、'))}</p>}
            <details className="mt-1 break-words">
              <summary className="cursor-pointer">{tr('进度与验收')}</summary>
              <p>{task.reason}</p><p>{task.acceptance}</p><p>{task.conclusion}</p><p>{task.evidence}</p>
            </details>
          </article>;
        })}
      </div>
    </details>
  );
}
