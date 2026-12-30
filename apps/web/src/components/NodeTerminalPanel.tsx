import { tr } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  PowerOff,
  Paperclip,
  RotateCcw,
  FileJson,
  FolderTree,
  GitBranch,
  Check,
  Copy,
  FileDiff,
  Inbox,
  Eye,
  Keyboard,
  Radio,
  CheckCircle2,
  Clock,
  Undo2,
  AlertCircle,
  Info,
  MoreHorizontal,
  MessageSquarePlus,
  Pencil,
  Trash2,
  Terminal as TerminalIcon,
  Sparkles,
  Bot,
  Cpu,
  ArrowUpCircle,
  ArrowLeftRight,
  ChevronDown,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../config/harnesses';
import {
  getNodeDisplayStatus,
  GlossaryTriggerModifier,
  HarnessClient,
  isNodeDoneUnread,
  MuhoNode,
  NodeResumeOptions,
  nodeDisplayName,
  TerminalTermCapture,
  ThemeId,
  isFrostTheme,
} from '../types/muho';
import { AttachmentPickerContext } from '../utils/workbenchTips';
import { messageQueueHint } from '../utils/messageQueue';
import { daemonApi } from '../api/daemonClient';
import { ReconcileStateBadge, shortHost, StatusBadge, StatusDot } from './StatusBadge';
import { type PtyPresentationState, XtermCanvas, XtermCanvasHandle } from './XtermCanvas';

interface NodeTerminalPanelProps {
  missionId: string;
  node: MuhoNode;
  theme: ThemeId;
  visible?: boolean;
  focused?: boolean;
  splitActiveHighlight?: boolean;
  splitDimmed?: boolean;
  focusNonce?: number;
  paneTitleSlot?: React.ReactNode;
  paneEndSlot?: React.ReactNode;
  liveMode?: boolean;
  onSendMessage: (nodeId: string, text: string, mode: 'aware' | 'steer') => void;
  onCompleteTurnFlush: () => void;
  onFlushQueuedSteer: () => void;
  onCancelMessage?: (messageId: string, missionId: string) => Promise<void>;
  cancellingMessageId?: string | null;
  onOpenInbox?: () => void;
  onTerminalQuickCommand: (cmd: string) => void;
  onAppendTerminalLine: (text: string) => void;
  onOpenSpawnModal: () => void;
  onEditNode?: () => void;
  onToggleWindowClose: () => void;
  onRestartNode?: (options?: NodeResumeOptions) => void;
  onSwitchHarness?: (nextClient: HarnessClient) => void;
  onEnsureNodeAlive?: () => Promise<{
    ok: boolean;
    status: string;
    error?: string;
  }>;
  restarting?: boolean;
  onDeleteNode?: () => void;
  onOpenSessionMirror: () => void;
  onPtyPresentationChange?: (state: PtyPresentationState) => void;
  onUserInteraction?: () => void;
  onJumpToDiff: () => void;
  onJumpToFiles?: () => void;
  onOpenPathInFiles?: (target: string, fallbackTarget?: string) => boolean;
  glossaryEnabled?: boolean;
  glossaryTrigger?: GlossaryTriggerModifier;
  glossaryContextLines?: number;
  onCaptureGlossaryTerm?: (capture: TerminalTermCapture) => void;
  onOpenSystemUpdates?: () => void;
}

function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (raw: string) => {
    const cleaned = raw.trim().replace(/^v/i, '');
    const [core = '', pre = ''] = cleaned.split('-', 2);
    const parts = core.split('.').map((p) => Number.parseInt(p, 10) || 0);
    return { major: parts[0] ?? 0, minor: parts[1] ?? 0, patch: parts[2] ?? 0, pre };
  };
  const a = parse(candidate);
  const b = parse(current);
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  if (!a.pre && b.pre) return true;
  if (a.pre && !b.pre) return false;
  return a.pre.localeCompare(b.pre) > 0;
}

const HARNESS_ORDER: readonly HarnessClient[] = HARNESS_CLIENTS;

function sessionNotice(state: MuhoNode['sessionBindingState']) {
  switch (state) {
    case 'conflict':
      return tr('主会话目标不明确，自动投递已暂停。请核对主会话 ID。');
    case 'child_view':
      return tr('当前正在查看子会话，自动投递已暂停。请在终端返回主会话。');
    case 'invalid_child':
      return tr('当前绑定的是子会话。请使用主会话 ID 重启终端。');
    default:
      return null;
  }
}

function SessionRestartDialog({ dialog, nodeId, bindingVersion, onRestart }: {
  dialog: React.RefObject<HTMLDialogElement | null>;
  nodeId: string;
  bindingVersion: number;
  onRestart: (options: NodeResumeOptions) => void;
}) {
  const [input, setInput] = useState('');
  const [review, setReview] = useState(false);
  const sessionId = input.trim();
  const valid = sessionId !== 'pending' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}$/.test(sessionId);
  const close = () => {
    setInput('');
    setReview(false);
    dialog.current?.close();
  };
  return (
    <dialog
      ref={dialog}
      aria-label={tr('按主会话 ID 重启')}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={close}
      className="m-auto w-[min(440px,92vw)] rounded-xl border border-hairline bg-surface p-5 text-[13px] text-primary shadow-2xl backdrop:bg-black/40"
    >
      <h2 className="mb-4 break-all text-[15px] font-semibold">{tr('按主会话 ID 重启')} · {nodeId}</h2>
      {review ? (
        <>
          <p className="break-all rounded-lg bg-canvas p-3 font-mono-code">{sessionId}</p>
          <p className="mt-3 text-secondary">{tr('重启将中断当前终端中的任务，并将此主会话设为恢复目标。')}</p>
        </>
      ) : (
        <label className="block">
          {tr('主会话 ID')}
          <input
            autoComplete="off" autoCapitalize="off" spellCheck={false}
            className="mt-2 block w-full rounded-lg border border-hairline bg-canvas px-3 py-2 font-mono-code"
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
      )}
      <footer className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={close}
          className="rounded-lg border border-hairline px-3 py-1.5 hover:bg-elevated">{tr('取消')}</button>
        {review ? (
          <>
            <button type="button" onClick={() => setReview(false)}
              className="rounded-lg px-3 py-1.5 hover:bg-elevated">{tr('上一步')}</button>
            <button type="button" onClick={() => {
              close();
              onRestart({ sessionId, bindingVersion });
            }} className="rounded-lg bg-rose-600 px-3 py-1.5 text-white">{tr('确认重启')}</button>
          </>
        ) : (
          <button type="button" disabled={!valid} onClick={() => setReview(true)}
            className="rounded-lg bg-accent px-3 py-1.5 text-[var(--accent-fg)] disabled:opacity-50">{tr('继续')}</button>
        )}
      </footer>
    </dialog>
  );
}

function renderHarnessIcon(kind: 'cpu' | 'sparkles' | 'bot' | 'terminal'): React.ReactNode {
  switch (kind) {
    case 'cpu':
      return <Cpu className="h-3.5 w-3.5" />;
    case 'bot':
      return <Bot className="h-3.5 w-3.5" />;
    case 'terminal':
      return <TerminalIcon className="h-3.5 w-3.5" />;
    default:
      return <Sparkles className="h-3.5 w-3.5" />;
  }
}

const HARNESS_META: Record<
  HarnessClient,
  { label: string; color: string; icon: React.ReactNode }
> = Object.fromEntries(
  HARNESS_CLIENTS.map((id) => {
    const m = HARNESS_UI_META[id];
    return [id, { label: m.shortLabel, color: m.textColorClass, icon: renderHarnessIcon(m.iconKind) }];
  }),
) as Record<HarnessClient, { label: string; color: string; icon: React.ReactNode }>;

export const NodeTerminalPanel: React.FC<NodeTerminalPanelProps> = ({
  missionId,
  node,
  theme,
  visible = true,
  focused = true,
  splitActiveHighlight = false,
  splitDimmed = false,
  focusNonce = 0,
  paneTitleSlot,
  paneEndSlot,
  liveMode = false,
  onSendMessage,
  onCompleteTurnFlush,
  onFlushQueuedSteer,
  onCancelMessage,
  cancellingMessageId,
  onOpenInbox,
  onTerminalQuickCommand,
  onAppendTerminalLine,
  onOpenSpawnModal,
  onEditNode,
  onToggleWindowClose,
  onRestartNode,
  onSwitchHarness,
  onEnsureNodeAlive,
  restarting = false,
  onDeleteNode,
  onOpenSessionMirror,
  onPtyPresentationChange,
  onUserInteraction,
  onJumpToDiff,
  onJumpToFiles,
  onOpenPathInFiles,
  glossaryEnabled = true,
  glossaryTrigger = 'meta',
  glossaryContextLines = 8,
  onCaptureGlossaryTerm,
  onOpenSystemUpdates,
}) => {
  const [input, setInput] = useState('');
  const [copiedCoord, setCopiedCoord] = useState(false);
  const [copiedSessionState, setCopiedSessionState] = useState<'idle' | 'probing' | 'copied' | 'missing'>('idle');
  const sessionDialog = useRef<HTMLDialogElement>(null);
  const copyProbe = useRef<AbortController | null>(null);
  const [observeOnly, setObserveOnly] = useState(!liveMode);
  const [wsStatus, setWsStatus] = useState<'idle' | 'connecting' | 'connected' | 'closed' | 'error'>('idle');
  const [queueOpen, setQueueOpen] = useState(false);
  const [liveTail, setLiveTail] = useState(false);
  const [showMeta, setShowMeta] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [changingHold, setChangingHold] = useState(false);
  const [holdError, setHoldError] = useState('');
  const [showHarnessMenu, setShowHarnessMenu] = useState(false);
  const [dismissedStaleKey, setDismissedStaleKey] = useState<string | null>(null);
  const [autoRecovering, setAutoRecovering] = useState(false);
  const [autoRecoverIssue, setAutoRecoverIssue] = useState<{
    status: string;
    error?: string;
  } | null>(null);

  const moreRef = useRef<HTMLDivElement>(null);
  const harnessRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XtermCanvasHandle>(null);
  const wasVisibleRef = useRef(false);
  const ensureFnRef = useRef(onEnsureNodeAlive);
  ensureFnRef.current = onEnsureNodeAlive;

  const frost = isFrostTheme(theme);
  const isTerminal = node.agent === null;
  const effectiveSessionId =
    node.agent?.sessionId && node.agent.sessionId !== 'pending'
      ? node.agent.sessionId
      : null;
  const bindingNotice = liveMode && node.agent ? sessionNotice(node.sessionBindingState) : null;
  const hasRealSession = Boolean(effectiveSessionId && !bindingNotice);
  const bindingVersion = node.bindingVersion;
  const canProbeSession = liveMode && bindingVersion === undefined && !node.sessionBindingState;
  const sessionUnavailable = !effectiveSessionId && !canProbeSession;
  const copySessionTitle = effectiveSessionId
    ? tr('复制 {0}', effectiveSessionId)
    : canProbeSession ? tr('探测并复制会话 ID') : tr('暂无会话');
  const isAgentLost = Boolean(!isTerminal && node.agentLost);
  const isDisconnected =
    node.status === 'disconnected' ||
    node.reconcileState === 'stopped' ||
    node.reconcileState === 'missing' ||
    isAgentLost;
  const isOffline = node.reconcileState === 'machine_offline';
  const canChooseSession = liveMode && !isOffline && node.agent && onRestartNode &&
    typeof bindingVersion === 'number' && Number.isSafeInteger(bindingVersion) && bindingVersion >= 0;
  const diffCount = node.diffs?.lastTurn.length ?? 0;
  const fullCoord = `${node.hc.machine} · ${node.hc.space}/${node.hc.tag}/${node.hc.paneId ?? 'none'}`;
  const effectiveCwd = node.workspace.effectivePath ?? node.workspace.path;
  const harness = node.agent ? HARNESS_META[node.agent.client] : null;
  const isStaleHarnessVersion = Boolean(
    liveMode &&
      !isTerminal &&
      !isDisconnected &&
      !isOffline &&
      node.hc.machine === 'local' &&
      node.harnessVersionStale &&
      node.harnessVersion &&
      node.installedHarnessVersion,
  );
  const staleVersionKey = isStaleHarnessVersion
    ? `${node.id}:${node.harnessVersion}:${node.installedHarnessVersion}`
    : null;
  const showStaleBanner = Boolean(isStaleHarnessVersion && dismissedStaleKey !== staleVersionKey);
  const currentKnownHarnessVersion = node.harnessVersion ?? node.installedHarnessVersion ?? null;
  const hasUpstreamHarnessUpdate = Boolean(
    liveMode &&
      !isTerminal &&
      !isDisconnected &&
      !isOffline &&
      node.hc.machine === 'local' &&
      !isStaleHarnessVersion &&
      currentKnownHarnessVersion &&
      node.latestHarnessVersion &&
      isNewerVersion(node.latestHarnessVersion, currentKnownHarnessVersion),
  );
  const liveWsUrl =
    typeof window !== 'undefined' &&
    liveMode &&
    !isDisconnected &&
    !isOffline &&
    !autoRecovering &&
    !restarting &&
    node.hc.paneId
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/nodes/${encodeURIComponent(node.id)}/terminal?mission=${encodeURIComponent(missionId)}`
      : undefined;

  useEffect(() => {
    setInput('');
    setCopiedCoord(false);
    setCopiedSessionState('idle');
    setObserveOnly(!liveMode);
    setLiveTail(false);
    setQueueOpen(false);
    setShowMeta(false);
    setShowMoreMenu(false);
    setShowHarnessMenu(false);
    setAutoRecovering(false);
    setAutoRecoverIssue(null);
    wasVisibleRef.current = false;
  }, [node.id, liveMode]);

  useEffect(() => {
    if (!isDisconnected && !isAgentLost) {
      setAutoRecoverIssue(null);
    }
  }, [isDisconnected, isAgentLost]);

  // On entering a visible Agent Node tab in live mode, verify live agent health and auto-recover if lost.
  // Pure Terminal Nodes (`node.agent === null`) and `machine_offline` nodes are never auto-recovered.
  useEffect(() => {
    const entering = visible && !wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (!entering || !liveMode || isTerminal || isOffline || bindingNotice || !ensureFnRef.current) {
      setAutoRecovering(false);
      return;
    }
    let cancelled = false;
    const knownLost = isDisconnected || isAgentLost;
    if (knownLost) {
      setAutoRecovering(true);
      setAutoRecoverIssue(null);
    }
    void ensureFnRef.current()
      .then((res) => {
        if (cancelled) return;
        if (res.status === 'circuit_open' || res.status === 'failed') {
          setAutoRecoverIssue({ status: res.status, error: res.error });
        } else {
          setAutoRecoverIssue(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setAutoRecoverIssue({
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        if (!cancelled) {
          setAutoRecovering(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [visible, liveMode, isTerminal, isOffline, missionId, node.id, bindingNotice]);

  const lastFocusNonceRef = useRef(focusNonce);
  useEffect(() => {
    if (focusNonce === lastFocusNonceRef.current) return;
    lastFocusNonceRef.current = focusNonce;
    if (!visible || focusNonce <= 0) return;
    const raf = requestAnimationFrame(() => {
      xtermRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusNonce, visible]);

  useEffect(() => {
    setCopiedSessionState('idle');
    return () => copyProbe.current?.abort();
  }, [missionId, node.id, node.hc.paneId, node.agent?.sessionId, node.bindingVersion, node.sessionBindingState, liveMode]);

  const writeClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below for restricted WebView clipboard contexts
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopySessionId = async () => {
    if (!node.agent) return;
    let sid = effectiveSessionId;
    if (!sid && canProbeSession) {
      copyProbe.current?.abort();
      const probe = new AbortController();
      copyProbe.current = probe;
      setCopiedSessionState('probing');
      try {
        sid = await daemonApi.getNodeSessionId(missionId, node.id, probe.signal);
      } catch {
        sid = null;
      }
      if (probe.signal.aborted) return;
    }
    if (!sid) {
      setCopiedSessionState('missing');
      window.setTimeout(() => setCopiedSessionState('idle'), 1800);
      return;
    }
    const ok = await writeClipboard(sid);
    setCopiedSessionState(ok ? 'copied' : 'missing');
    window.setTimeout(() => {
      setCopiedSessionState('idle');
      setShowMoreMenu(false);
    }, 900);
  };

  useEffect(() => {
    if (!showMoreMenu && !showHarnessMenu) return;
    const onDown = (e: MouseEvent) => {
      if (showMoreMenu && moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
      if (showHarnessMenu && harnessRef.current && !harnessRef.current.contains(e.target as Node)) {
        setShowHarnessMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowMoreMenu(false);
        setShowHarnessMenu(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showMoreMenu, showHarnessMenu]);

  useEffect(() => {
    if (!isTerminal || !liveTail || isDisconnected || isOffline) return;
    let tick = 0;
    const samples = [
      '[GPU 0] util=94% | VRAM 41.2/80.0 GiB | temp 62°C | pwr 348W',
      '[step=1420] loss=0.1389 | grad_norm=0.42 | lr=2.4e-5 | throughput=184 tok/s',
      '[GPU 0] util=96% | VRAM 41.8/80.0 GiB | temp 63°C | pwr 355W',
      '[step=1440] loss=0.1364 | val_acc=91.6% | checkpoint skipped',
    ];
    const timer = window.setInterval(() => {
      const line = samples[tick % samples.length];
      if (line) onAppendTerminalLine(line);
      tick += 1;
    }, 1800);
    return () => window.clearInterval(timer);
  }, [isTerminal, liveTail, isDisconnected, isOffline, onAppendTerminalLine]);

  const sendLiveOrDemoTerminalCommand = (raw: string) => {
    if (liveWsUrl && xtermRef.current) {
      const payload = raw === 'Ctrl+C' ? '\x03' : `${raw}\r`;
      xtermRef.current.sendRaw(payload);
      xtermRef.current.focus();
      return;
    }
    onTerminalQuickCommand(raw);
  };

  const submitText = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || isDisconnected || isOffline) return;
    if (isTerminal) {
      if (!liveWsUrl && observeOnly) return;
      sendLiveOrDemoTerminalCommand(trimmed);
    } else {
      onSendMessage(node.id, trimmed, 'aware');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    submitText(input);
    setInput('');
  };

  const connected = Boolean(liveWsUrl && wsStatus === 'connected');
  const publishPicker = React.useContext(AttachmentPickerContext);
  React.useLayoutEffect(() => {
    if (!publishPicker || !connected || !visible || !focused || isTerminal) return;
    publishPicker({ missionId, nodeId: node.id, choose: () => xtermRef.current?.chooseFiles() });
    return () => publishPicker(null);
  }, [connected, visible, focused, isTerminal, missionId, node.id, publishPicker]);

  const readyForTask = !isTerminal && !bindingNotice && connected && !observeOnly && !node.hasPendingRequest &&
    (node.status === 'idle' || node.status === 'done') && node.queuedMessages.length === 0;
  const sending = node.queuedMessages.every((message) => message.status === 'delivering');
  const needsAction = !sending && (node.status === 'blocked' || node.status === 'need_human');
  const focusTerminal = () => {
    if (observeOnly) xtermRef.current?.takeControl();
    xtermRef.current?.focus({ scrollToBottom: true });
  };

  const toggleDeliveryHold = async () => {
    setShowMoreMenu(false);
    setChangingHold(true);
    setHoldError('');
    try {
      const result = await daemonApi.setNodeDeliveryHold(missionId, node.id, node.deliveryHold ?? null);
      if (result.delivery_hold) focusTerminal();
    } catch (error) {
      setHoldError(error instanceof Error ? error.message : tr('切换任务接管状态失败'));
    } finally {
      setChangingHold(false);
    }
  };

  const copyCoord = () => {
    navigator.clipboard?.writeText(fullCoord);
    setCopiedCoord(true);
    setTimeout(() => setCopiedCoord(false), 1200);
  };

  const harnessPicker = node.agent && harness && onSwitchHarness && (
    <div ref={harnessRef} className="term-harness relative shrink-0">
      <button
        type="button"
        disabled={restarting}
        onClick={() => {
          setShowMoreMenu(false);
          setShowHarnessMenu((v) => !v);
        }}
        title={tr('切换 Harness（当前：{0}）', harness.label)}
        aria-label={tr('切换 Harness（当前：{0}）', harness.label)}
        aria-expanded={showHarnessMenu}
        className={`inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
          showHarnessMenu
            ? 'border-strong bg-elevated text-primary'
            : 'border-hairline bg-elevated/45 text-secondary hover:bg-elevated hover:text-primary'
        }`}
      >
        <span className={`inline-flex shrink-0 ${harness.color}`}>{harness.icon}</span>
        <span className={frost ? 'hidden @[360px]/term-bar:inline text-primary' : 'hidden @[520px]/term-bar:inline text-primary'}>
          {harness.label}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
      </button>

      {showHarnessMenu && (
        <div className={`muho-popover absolute ${frost ? 'left-0' : 'right-0'} top-full mt-1.5 z-40 w-56 rounded-xl border border-strong bg-surface p-1.5 shadow-xl text-[12px]`}>
          <div className="px-2.5 py-1 text-[10.5px] font-medium text-muted">
            {tr('切换 Harness')}
          </div>
          {HARNESS_ORDER.map((client) => {
            const meta = HARNESS_META[client];
            const active = node.agent?.client === client;
            return (
              <button
                key={client}
                type="button"
                disabled={active || restarting}
                onClick={() => {
                  setShowHarnessMenu(false);
                  if (!active) onSwitchHarness(client);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                  active
                    ? 'bg-elevated/75 text-primary font-medium cursor-default'
                    : 'text-primary hover:bg-elevated cursor-pointer disabled:opacity-50'
                }`}
              >
                <span className="inline-flex items-center gap-2 whitespace-nowrap">
                  <span className={`inline-flex shrink-0 ${meta.color}`}>{meta.icon}</span>
                  <span>{meta.label}</span>
                </span>
                {active && (
                  <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-600 dark:text-emerald-400 shrink-0 whitespace-nowrap">
                    <Check className="h-3 w-3" />
                    <span>{tr('当前')}</span>
                  </span>
                )}
              </button>
            );
          })}
          <div className="mt-1 px-2.5 py-1 text-[10.5px] leading-snug text-muted">
            {liveMode
              ? isOffline
                ? tr('机器离线，切换将先保存配置')
                : tr('切换后清空原会话并重启终端')
              : tr('切换将重置当前演示会话')}
          </div>
          {onEditNode && (
            <>
              <div className="my-1 h-px bg-[var(--border-hairline)]" />
              <button
                type="button"
                onClick={() => {
                  setShowHarnessMenu(false);
                  onEditNode();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-nowrap">{tr('自定义模型 / Effort…')}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      data-split-focused={splitActiveHighlight ? 'true' : undefined}
      className="node-terminal flex h-full flex-col min-h-0 bg-canvas p-2"
    >
      {/* Herdr-style crisp framed session card */}
      <div
        className={`flex flex-1 min-h-0 flex-col rounded-xl border bg-herdr-pane shadow-2xs overflow-hidden transition-colors ${
          splitActiveHighlight ? 'border-[var(--accent)]/60' : 'border-hairline'
        }`}
      >
        {/* Session controls */}
        <div
          className={`term-bar @container/term-bar relative z-20 flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hairline px-2.5 @[420px]/term-bar:px-3 bg-surface transition-opacity ${
            splitDimmed ? 'opacity-80 hover:opacity-100' : ''
          }`}
        >
          {paneTitleSlot}
          {frost && harnessPicker}
          <div className="flex flex-1 items-center gap-1.5 @[420px]/term-bar:gap-2 min-w-0 overflow-hidden">
            {frost && harnessPicker ? (
              node.agent?.config?.model && (
                <button
                  type="button"
                  disabled={!onEditNode}
                  onClick={onEditNode}
                  title={onEditNode ? tr('点击切换 Harness / 模型 / Effort') : node.agent.config.model}
                  className="hidden @[580px]/term-bar:inline truncate rounded-md px-1 py-0.5 font-mono-code text-[11.5px] text-secondary enabled:hover:bg-elevated enabled:cursor-pointer"
                >
                  {node.agent.config.model}
                </button>
              )
            ) : harness ? (
              onEditNode ? (
                <button
                  type="button"
                  onClick={onEditNode}
                  title={tr('点击切换 Harness / 模型 / Effort')}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[12px] font-semibold shrink-0 hover:bg-elevated transition-colors cursor-pointer ${harness.color}`}
                >
                  {harness.icon}
                  <span>{harness.label}</span>
                  {node.agent?.config?.model && (
                    <span className="hidden @[640px]/term-bar:inline font-mono-code text-[10.5px] font-normal text-muted">
                      {node.agent.config.model}
                    </span>
                  )}
                </button>
              ) : (
                <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-semibold shrink-0 ${harness.color}`}>
                  {harness.icon}
                  <span>{harness.label}</span>
                </span>
              )
            ) : (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-semibold shrink-0 text-violet-600 dark:text-violet-400">
                <TerminalIcon className="h-3.5 w-3.5" />
                <span>Shell PTY</span>
              </span>
            )}

            {frost ? (
              node.hc.machine !== 'local' && (
                <span title={fullCoord} className="hidden @[480px]/term-bar:inline truncate text-[11.5px] text-muted">
                  {shortHost(node.hc.machine)}
                </span>
              )
            ) : (
              <>
                <span
                  title={effectiveCwd}
                  className="hidden @[380px]/term-bar:block truncate min-w-0 font-mono-code text-[11.5px] text-secondary"
                >
                  {node.hc.machine !== 'local' ? `${shortHost(node.hc.machine)}:` : ''}
                  {effectiveCwd}
                </span>

                <button
                  onClick={copyCoord}
                  title={tr('点击复制 hc 坐标：{0}', fullCoord)}
                  className="hidden @[540px]/term-bar:inline-flex min-w-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-mono-code text-[10.5px] text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  <span className="truncate">
                    {node.hc.tag}/{node.hc.paneId ?? '—'}
                  </span>
                  {copiedCoord && <Check className="h-3 w-3 text-emerald-500" />}
                </button>
              </>
            )}

            {readyForTask ? (
              <button
                type="button"
                onClick={focusTerminal}
                title={tr('在终端输入任务，按 Enter 发送')}
                className="term-ready hidden @[300px]/term-bar:inline-flex shrink-0 items-center gap-1.5 rounded-md border border-hairline bg-surface px-2 py-1 text-[11px] font-medium text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <StatusDot status={getNodeDisplayStatus(node)} size="sm" />
                <span className={frost ? '' : 'hidden @[700px]/term-bar:inline'}>
                  {node.status === 'idle'
                    ? tr('空闲')
                    : isNodeDoneUnread(node)
                      ? tr('本轮结束')
                      : tr('本轮结束 · 已查看')}
                  {!frost && ' · '}
                </span>
                {!frost && (node.status === 'idle' ? tr('输入任务') : tr('继续输入'))}
              </button>
            ) : (
              <span className="hidden @[300px]/term-bar:inline-flex shrink-0">
                <StatusBadge status={getNodeDisplayStatus(node)} compact />
              </span>
            )}
            <span className="inline-flex @[300px]/term-bar:hidden shrink-0">
              <StatusDot status={getNodeDisplayStatus(node)} size="sm" />
            </span>
            {node.hasPendingRequest && onOpenInbox && (
              <button
                type="button"
                onClick={onOpenInbox}
                title={tr('打开收件箱查看待确认事项')}
                aria-label={tr('查看收件箱待确认事项')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 cursor-pointer"
              >
                <Inbox className="size-3.5" />
                <span className="hidden @[650px]/term-bar:inline">{tr('待确认')}</span>
              </button>
            )}

            {node.reconcileState !== 'synced' && (
              <span className="hidden @[460px]/term-bar:inline-flex shrink-0">
                <ReconcileStateBadge state={node.reconcileState} />
              </span>
            )}

            {isStaleHarnessVersion && !showStaleBanner && (
              <button
                type="button"
                onClick={() => setDismissedStaleKey(null)}
                title={tr('当前终端运行旧版 {0} (v{1})，本机已安装 v{2}，点击展开刷新提示', harness?.label ?? node.agent?.client, node.harnessVersion, node.installedHarnessVersion)}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 transition-colors cursor-pointer shrink-0"
              >
                <ArrowUpCircle className="h-3 w-3" />
                <span>{tr('旧版待刷新')}</span>
              </button>
            )}

            {hasUpstreamHarnessUpdate && onOpenSystemUpdates && (
              <button
                type="button"
                onClick={onOpenSystemUpdates}
                title={tr('发现 {0} 新版本 v{1}（当前 v{2}），前往「系统与更新」升级', harness?.label ?? node.agent?.client, node.latestHarnessVersion, currentKnownHarnessVersion)}
                className="hidden @[580px]/term-bar:inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors cursor-pointer shrink-0"
              >
                <ArrowUpCircle className="h-3 w-3" />
                <span>{tr('新版 v')}{node.latestHarnessVersion}</span>
              </button>
            )}
          </div>

          <div className="term-actions flex items-center gap-1 shrink-0">
            {/* Only show a quiet control pill if connecting or another tab currently owns PTY control */}
            {liveWsUrl && wsStatus === 'connecting' && (
              <span className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md border border-hairline bg-surface px-2 text-[11px] text-muted">
                {tr('连接中…')}
              </span>
            )}
            {liveWsUrl && observeOnly && wsStatus === 'connected' && (
              <button
                type="button"
                onClick={focusTerminal}
                title={tr('另一个标签页正在控制终端，直接打字或点击即可接管')}
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md border border-hairline bg-surface px-2 text-[11px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <Eye className="h-3 w-3 shrink-0" />
                <span className="hidden @[460px]/term-bar:inline">{tr('多端同步 · 接管')}</span>
                <span className="inline @[460px]/term-bar:hidden">{tr('接管')}</span>
              </button>
            )}

            {isDisconnected && !isOffline && (
              <button
                onClick={onToggleWindowClose}
                disabled={restarting}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-emerald-600 px-2 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className={`h-3 w-3 ${restarting ? 'animate-spin' : ''}`} />
                {restarting
                  ? tr('重启中…')
                  : node.agent
                    ? hasRealSession
                      ? tr('恢复会话')
                      : tr('重新启动')
                    : tr('重建 PTY')}
              </button>
            )}

            {!liveMode && !isTerminal && node.status === 'working' && !isOffline && (
              <button
                onClick={onCompleteTurnFlush}
                title={tr('模拟完成当前回合 → done（自动合并投递队列消息）')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                <CheckCircle2 className="h-3 w-3" />
                <span>{tr('完成回合')}</span>
                {node.queuedMessages.length > 0 && (
                  <span className="font-mono-code text-[10px]">
                    ({node.queuedMessages.length})
                  </span>
                )}
              </button>
            )}

            {!liveMode && isTerminal && (
              <button
                type="button"
                onClick={() => setLiveTail((v) => !v)}
                className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                  liveTail
                    ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                    : 'border-hairline bg-surface text-secondary hover:bg-elevated hover:text-primary'
                }`}
              >
                <Radio className={`h-3 w-3 ${liveTail ? 'animate-pulse' : ''}`} />
                Live Tail
              </button>
            )}

            {diffCount > 0 && (
              <button
                onClick={onJumpToDiff}
                title={tr('查看该节点改动 (Changes)')}
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <FileDiff className="h-3.5 w-3.5" />
                <span className="hidden @[600px]/term-bar:inline">{tr('改动')}</span>
                <span className="font-mono-code text-[10px] text-muted">{diffCount}</span>
              </button>
            )}

            {liveMode && node.agent && (
              <button
                type="button"
                disabled={!connected}
                onClick={() => xtermRef.current?.chooseFiles()}
                title={tr('选择文件或拖入终端，上传后插入路径（每个文件最多 16 MiB）')}
                aria-label={tr('添加文件')}
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span className="hidden @[760px]/term-bar:inline">{tr('添加文件')}</span>
              </button>
            )}

            {!frost && onJumpToFiles && (
              <button
                type="button"
                onClick={onJumpToFiles}
                title={tr('在只读文件浏览器中查看该节点目录')}
                className="hidden @[420px]/term-bar:inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <FolderTree className="h-3.5 w-3.5" />
                <span className="hidden @[600px]/term-bar:inline">{tr('文件')}</span>
              </button>
            )}

            {!frost && node.agent && (
              <button
                onClick={onOpenSessionMirror}
                title={tr('查看 sessions/*.jsonl 镜像')}
                className="hidden @[420px]/term-bar:inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <FileJson className="h-3.5 w-3.5" />
                <span className="hidden @[600px]/term-bar:inline">{tr('会话')}</span>
              </button>
            )}

            {liveMode && !isOffline && node.agent && onRestartNode && (
              <button
                type="button"
                disabled={restarting}
                onClick={() => onRestartNode({ fresh: true })}
                aria-label={tr('新开会话')}
                title={tr('重启终端并新开 {0} 会话（清空当前 Session ID）', harness?.label ?? node.agent.client)}
                className="hidden @[460px]/term-bar:inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span className="hidden @[680px]/term-bar:inline">
                  {restarting ? tr('重启中…') : tr('新开会话')}
                </span>
              </button>
            )}

            {!frost && harnessPicker}

            <button
              aria-expanded={showMeta}
              onClick={() => setShowMeta((v) => !v)}
              title={tr('节点元数据与工作区信息')}
              className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                showMeta
                  ? 'bg-accent-soft text-accent'
                  : 'text-secondary hover:bg-elevated hover:text-primary'
              }`}
            >
              <Info className="h-3.5 w-3.5" />
            </button>

            <div ref={moreRef} className="relative">
              <button
                onClick={() => {
                  setShowHarnessMenu(false);
                  setShowMoreMenu((v) => !v);
                }}
                aria-expanded={showMoreMenu}
                title={tr('更多节点操作')}
                className="flex h-6 w-6 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>

              {showMoreMenu && (
                <div className="muho-popover absolute right-0 top-full mt-1.5 z-40 w-60 rounded-xl border border-strong bg-surface p-1.5 shadow-xl text-[12px]">
                  {canChooseSession && (
                    <button
                      type="button"
                      disabled={restarting || autoRecovering}
                      onClick={() => {
                        setShowMoreMenu(false);
                        sessionDialog.current?.showModal();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                      {tr('按主会话 ID 重启')}
                    </button>
                  )}
                  {liveMode && node.agent && !node.deliveryHold && (
                    <button
                      type="button"
                      disabled={changingHold}
                      onClick={toggleDeliveryHold}
                      title={tr('接管期间暂停此节点的消息投递')}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                    >
                      <Keyboard className="h-3.5 w-3.5 text-accent" />
                      {tr('接管任务并暂停投递')}
                    </button>
                  )}
                  {!frost && node.agent && harness && onSwitchHarness && (
                    <button
                      type="button"
                      disabled={restarting}
                      onClick={() => {
                        setShowMoreMenu(false);
                        setShowHarnessMenu(true);
                      }}
                      title={tr('当前：{0}，点击切换 Harness', harness.label)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2 shrink-0 whitespace-nowrap">
                        <ArrowLeftRight className="h-3.5 w-3.5 text-accent shrink-0" />
                        <span>{tr('切换 Harness')}</span>
                      </span>
                      <span className="text-[11px] text-muted truncate max-w-[82px]">
                        {harness.label}
                      </span>
                    </button>
                  )}
                  {frost && onJumpToFiles && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false);
                        onJumpToFiles();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                    >
                      <FolderTree className="h-3.5 w-3.5 text-secondary" />
                      {tr('节点文件')}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setShowMoreMenu(false);
                      onOpenSpawnModal();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                  >
                    <GitBranch className="h-3.5 w-3.5 text-accent shrink-0" />
                    <span className="whitespace-nowrap">{tr('派生子节点')}</span>
                  </button>
                  {node.agent && (
                    <>
                      <button
                        type="button"
                        disabled={copiedSessionState === 'probing' || sessionUnavailable}
                        onClick={() => void handleCopySessionId()}
                        title={copySessionTitle}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-60 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2 shrink-0 whitespace-nowrap">
                          {copiedSessionState === 'copied' ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                          )}
                          <span>
                            {copiedSessionState === 'probing'
                              ? tr('探测中…')
                              : copiedSessionState === 'copied'
                                ? tr('已复制 ID')
                                : copiedSessionState === 'missing' || sessionUnavailable
                                  ? tr('暂无会话')
                                  : tr('复制会话 ID')}
                          </span>
                        </span>
                        {effectiveSessionId && copiedSessionState === 'idle' && (
                          <span className="min-w-0 font-mono-code text-[10px] text-muted truncate max-w-[78px]">
                            {effectiveSessionId}
                          </span>
                        )}
                      </button>
                      <button
                        onClick={() => {
                          setShowMoreMenu(false);
                          onOpenSessionMirror();
                        }}
                        title={tr('查看 sessions/*.jsonl 镜像')}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                      >
                        <FileJson className="h-3.5 w-3.5 text-violet-500 shrink-0" />
                        <span className="whitespace-nowrap">{tr('会话镜像')}</span>
                      </button>
                    </>
                  )}
                  {!liveMode && !isTerminal && node.status === 'working' && !isOffline && (
                    <button
                      onClick={() => {
                        setShowMoreMenu(false);
                        onCompleteTurnFlush();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      <span className="whitespace-nowrap">{tr('模拟完成回合')}</span>
                    </button>
                  )}
                  {liveMode && !isOffline && onRestartNode && (
                    <>
                      <button
                        disabled={restarting}
                        onClick={() => {
                          setShowMoreMenu(false);
                          onRestartNode({ fresh: false });
                        }}
                        title={
                          node.agent
                            ? tr('重启终端并重载环境，自动恢复当前会话')
                            : tr('重启终端并重载环境')
                        }
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw
                          className={`h-3.5 w-3.5 text-emerald-500 shrink-0 ${restarting ? 'animate-spin' : ''}`}
                        />
                        <span className="whitespace-nowrap">
                          {restarting
                            ? tr('重启中…')
                            : node.agent
                              ? tr('重启并恢复会话')
                              : tr('重启终端')}
                        </span>
                      </button>
                      {node.agent && (
                        <button
                          disabled={restarting}
                          onClick={() => {
                            setShowMoreMenu(false);
                            onRestartNode({ fresh: true });
                          }}
                          title={tr('清空当前 Session ID 并重启终端新建会话')}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-secondary hover:bg-elevated hover:text-primary disabled:opacity-50 cursor-pointer"
                        >
                          <PowerOff className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                          <span className="whitespace-nowrap">{tr('重启并新建会话')}</span>
                        </button>
                      )}
                    </>
                  )}
                  {(!liveMode || (!onRestartNode && isDisconnected)) && (
                    <button
                      onClick={() => {
                        setShowMoreMenu(false);
                        onToggleWindowClose();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                    >
                      {isDisconnected ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                          <span className="whitespace-nowrap">
                            {node.agent ? tr('恢复会话') : tr('重建终端')}
                          </span>
                        </>
                      ) : (
                        <>
                          <PowerOff className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                          <span className="whitespace-nowrap">{tr('模拟关闭')}</span>
                        </>
                      )}
                    </button>
                  )}
                  {onEditNode && (
                    <button
                      onClick={() => {
                        setShowMoreMenu(false);
                        onEditNode();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-elevated cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5 text-secondary shrink-0" />
                      <span className="whitespace-nowrap">{tr('编辑节点')}</span>
                    </button>
                  )}
                  {onDeleteNode && (
                    <>
                      <div className="my-1 h-px bg-[var(--border-hairline)]" />
                      <button
                        onClick={() => {
                          setShowMoreMenu(false);
                          onDeleteNode();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="whitespace-nowrap">{tr('删除节点')}</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            {paneEndSlot}
          </div>
        </div>

        {canChooseSession && visible && !restarting && (
          <SessionRestartDialog
            key={bindingVersion}
            dialog={sessionDialog}
            nodeId={node.id}
            bindingVersion={bindingVersion}
            onRestart={onRestartNode}
          />
        )}
        {bindingNotice && (
          <div role="status" className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[12px] text-amber-900 dark:text-amber-200">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {bindingNotice}
          </div>
        )}

        {/* Collapsible Node Inspector Strip */}
        {showMeta && (
          <div className="shrink-0 border-b border-hairline bg-elevated/45 px-4 py-2.5 text-[11.5px] space-y-1.5">
            <div className="flex items-center gap-2 text-primary font-medium">
              <span>{nodeDisplayName(node)}</span>
              {node.name && node.name !== node.id && (
                <code className="font-mono-code text-[10.5px] font-normal text-muted">
                  id: {node.id}
                </code>
              )}
              {node.description && (
                <span className="text-secondary font-normal">· {node.description}</span>
              )}
            </div>
            <div className="grid grid-cols-[92px_1fr] gap-y-1 font-mono-code text-[11px]">
              <span className="text-muted">{tr('hc 坐标')}</span>
              <span className="text-secondary break-all">
                {fullCoord}
                {frost && (
                  <button
                    type="button"
                    onClick={copyCoord}
                    title={tr('点击复制 hc 坐标：{0}', fullCoord)}
                    className="ml-2 inline-flex items-center gap-1 rounded px-1 text-muted hover:text-primary cursor-pointer"
                  >
                    {copiedCoord ? <Check size={12} /> : <Copy size={12} />}
                    {tr('复制')}
                  </button>
                )}
              </span>
              <span className="text-muted">{tr('工作目录')}</span>
              <span className="text-secondary break-all">
                {effectiveCwd}
                {node.workspace.inheritFrom && (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 text-violet-600 dark:text-violet-300">
                    <GitBranch className="h-2.5 w-2.5" />
                    {tr('继承')} {node.workspace.inheritFrom}
                  </span>
                )}
              </span>
              {node.agent && (
                <>
                  <span className="text-muted">session</span>
                  <span className="inline-flex items-center gap-1.5 text-secondary min-w-0">
                    <span className="truncate">
                      {node.agent.client} · {effectiveSessionId ?? tr('暂无会话')}
                      {node.agent.config?.model ? ` · ${node.agent.config.model}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopySessionId()}
                      disabled={copiedSessionState === 'probing' || sessionUnavailable}
                      title={copySessionTitle}
                      className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10.5px] text-muted hover:bg-surface hover:text-primary transition-colors cursor-pointer shrink-0"
                    >
                      {copiedSessionState === 'copied' ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-500" />
                          <span className="text-emerald-600 dark:text-emerald-400">{tr('已复制')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>{tr('复制')}</span>
                        </>
                      )}
                    </button>
                  </span>
                  {(node.harnessVersion || node.installedHarnessVersion) && (
                    <>
                      <span className="text-muted">{tr('harness 版本')}</span>
                      <span className="text-secondary">
                        {node.harnessVersion ? `v${node.harnessVersion}` : tr('未知')}
                        {isStaleHarnessVersion && node.installedHarnessVersion && (
                          <span className="ml-1.5 text-amber-700 dark:text-amber-300">
                            {tr('（本机已更新至 v')}{node.installedHarnessVersion}{tr('，需刷新终端）')}
                          </span>
                        )}
                        {!isStaleHarnessVersion && hasUpstreamHarnessUpdate && node.latestHarnessVersion && (
                          <span className="ml-1.5 text-emerald-700 dark:text-emerald-300">
                            {tr('（上游可更新至 v')}{node.latestHarnessVersion}）
                          </span>
                        )}
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
            {node.agent?.role && (
              <div className="text-[11px] text-secondary pt-0.5">{node.agent.role}</div>
            )}
          </div>
        )}

        {/* Stale Harness Version Banner: prompts user to refresh session & terminal onto newly installed binary */}
        {showStaleBanner && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-900 dark:text-amber-200">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <ArrowUpCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="leading-snug">
                {tr('当前终端运行的是旧版')} <strong>{harness?.label ?? node.agent?.client}</strong>（
                <code className="font-mono-code text-[11px]">v{node.harnessVersion}</code>
                {tr('），本机已安装')}{' '}
                <code className="font-mono-code text-[11px]">v{node.installedHarnessVersion}</code>
                {tr('。刷新会话并重启终端即可启用新版本（保留当前上下文）。')}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {onRestartNode && (
                <button
                  type="button"
                  disabled={restarting}
                  onClick={() => onRestartNode({ fresh: false })}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  <RotateCcw className={`h-3 w-3 ${restarting ? 'animate-spin' : ''}`} />
                  <span>{restarting ? tr('正在刷新…') : tr('刷新会话并重启终端')}</span>
                </button>
              )}
              <button
                type="button"
                title={tr('暂不提示')}
                onClick={() => setDismissedStaleKey(staleVersionKey)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-amber-700/80 dark:text-amber-300/80 hover:bg-amber-500/15 hover:text-amber-900 dark:hover:text-amber-100 transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Real xterm.js Terminal Canvas */}
        <div className="relative flex-1 min-h-0 flex flex-col bg-herdr-pane">
          {(autoRecovering || restarting) && !isTerminal && !isOffline && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-herdr-pane/92 backdrop-blur-[1px] px-6 text-center">
              <RotateCcw className="h-5 w-5 animate-spin text-emerald-500" />
              <div className="text-[13px] font-medium text-primary">
                {restarting
                  ? tr('正在重启终端…')
                  : tr('正在自动恢复 {0} 会话…', harness?.label ?? node.agent?.client)}
              </div>
              <p className="max-w-md text-[11.5px] text-secondary">
                {restarting
                  ? tr('正在应用最新 Harness 与环境配置，请稍候')
                  : node.agentLostReason === 'shell_fallback'
                    ? tr('检测到终端已回退至裸 Shell（可能由重启导致），正在重建环境并恢复上下文')
                    : hasRealSession
                      ? tr('正在按原会话 {0} 恢复进程并同步环境', effectiveSessionId)
                      : tr('正在重新拉起 Agent 进程并同步环境')}
              </p>
            </div>
          )}

          <XtermCanvas
            ref={xtermRef}
            missionId={missionId}
            node={node}
            theme={theme}
            visible={visible}
            connected={connected}
            disabled={isDisconnected || isOffline || autoRecovering || restarting}
            readOnly={liveWsUrl ? observeOnly : isTerminal && observeOnly}
            liveWsUrl={liveWsUrl}
            onModeSync={(obs) => setObserveOnly(obs)}
            onWsStatusChange={(st) => setWsStatus(st)}
            onPtyPresentationChange={onPtyPresentationChange}
            onUserInteraction={onUserInteraction}
            onSubmitInput={submitText}
            onInterrupt={
              isTerminal ? () => sendLiveOrDemoTerminalCommand('Ctrl+C') : undefined
            }
            glossaryEnabled={glossaryEnabled}
            glossaryTrigger={glossaryTrigger}
            glossaryContextLines={glossaryContextLines}
            onCaptureGlossaryTerm={onCaptureGlossaryTerm}
            onOpenPathInFiles={onOpenPathInFiles}
          />

          {/* Offline / Disconnected minimal alert banner */}
          {isOffline && (
            <div className="shrink-0 border-t border-rose-500/25 bg-rose-500/10 px-4 py-2 text-[11.5px] text-rose-700 dark:text-rose-300">
              <code className="font-mono-code font-semibold">
                machine_offline ({node.hc.machine})
              </code>{' '}
              {tr('· 请通过 Reconcile 或 Inbox 完成')}{' '}
              <code className="font-mono-code">hc machine login</code>
            </div>
          )}

          {isDisconnected && !isOffline && !autoRecovering && !restarting && (
            <div className="shrink-0 border-t border-rose-500/25 bg-rose-500/10 px-4 py-2 flex items-center justify-between gap-2 text-[11.5px] text-rose-700 dark:text-rose-300">
              <span className="min-w-0 truncate">
                {autoRecoverIssue?.status === 'circuit_open'
                  ? tr('自动恢复已暂停（连续退出）· {0}', autoRecoverIssue.error ?? tr('请手动重试或全新启动'))
                  : autoRecoverIssue?.status === 'failed'
                    ? tr('自动恢复失败 · {0}', autoRecoverIssue.error ?? tr('请手动重试'))
                    : node.agentLostReason === 'shell_fallback'
                      ? tr('{0} 进程已退出至裸终端 · {1}', harness?.label ?? node.agent?.client ?? 'Agent', hasRealSession ? tr('可恢复会话 ({0})', effectiveSessionId) : tr('可重新拉起'))
                      : tr('进程已退出 · {0}', node.agent
                            ? hasRealSession
                              ? tr('可原坐标恢复会话 ({0})', effectiveSessionId)
                              : tr('点击重新启动 {0}，或切换 Harness 后重启', harness?.label ?? node.agent.client)
                            : tr('可原坐标重建纯 Terminal'))}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {node.agent && onRestartNode && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutoRecoverIssue(null);
                      onRestartNode({ fresh: true });
                    }}
                    className="rounded-md border border-amber-500/35 bg-surface px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-elevated cursor-pointer"
                  >
                    {tr('全新启动')}
                  </button>
                )}
                {node.agent && onEditNode && (
                  <button
                    type="button"
                    onClick={onEditNode}
                    className="rounded-md border border-rose-500/30 bg-surface px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-elevated cursor-pointer"
                  >
                    {tr('切换 Harness / 配置')}
                  </button>
                )}
                <button
                  onClick={() => {
                    setAutoRecoverIssue(null);
                    onToggleWindowClose();
                  }}
                  className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 cursor-pointer"
                >
                  {node.agent ? (hasRealSession ? tr('恢复会话') : tr('重新启动')) : tr('重建 PTY')}
                </button>
              </div>
            </div>
          )}
        </div>

        {liveMode && node.agent && (node.deliveryHold || holdError) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline bg-surface px-3 py-2 text-xs">
            <span role="status" className="flex-1 basis-48 text-secondary">
              {holdError || tr('任务已接管，消息暂停投递。请核对当前进度和待发指令。')}
            </span>
            {node.deliveryHold && node.status === 'working' && (
              <button
                type="button"
                disabled={!connected}
                title={tr('向当前节点终端发送一次 Ctrl+C，请查看终端确认是否中断')}
                className="shrink-0 rounded-md border border-hairline px-2 py-1 text-rose-600 disabled:opacity-50 dark:text-rose-400"
                onClick={() => {
                  if (!xtermRef.current?.sendRaw('\x03')) {
                    setHoldError(tr('终端未连接，无法发送中断键'));
                    return;
                  }
                  setHoldError('');
                  xtermRef.current.focus({ scrollToBottom: true });
                }}
              >
                {tr('发送 Ctrl+C')}
              </button>
            )}
            {node.deliveryHold && (
              <button
                type="button"
                onClick={toggleDeliveryHold}
                disabled={changingHold}
                className="shrink-0 rounded-md bg-accent px-2 py-1 text-[var(--accent-fg)] disabled:opacity-50"
              >
                {tr('已核对，交回 Bot')}
              </button>
            )}
            {holdError && (
              <button type="button" title={tr('关闭提示')} onClick={() => setHoldError('')}>
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
        {!isTerminal && node.queuedMessages.length > 0 && (
          <section aria-label={tr('待发消息')} className="shrink-0 border-t border-hairline bg-surface">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-[12px]">
              <div role="status" className="flex min-w-0 flex-1 basis-52 items-center gap-2">
                {needsAction ? (
                  <AlertCircle className="size-4 shrink-0 text-orange-600 dark:text-orange-400" />
                ) : (
                  <Clock className="size-4 shrink-0 text-secondary" />
                )}
                <span className="font-medium text-primary whitespace-nowrap">
                  {sending
                    ? tr('{0} 条发送中', node.queuedMessages.length)
                    : tr('{0} 条待发', node.queuedMessages.length)}
                </span>
                {!sending && !node.deliveryHold && <span className="text-secondary">{messageQueueHint(node)}</span>}
              </div>
              <div className="ml-auto flex items-center gap-2">
                {needsAction && node.status === 'blocked' && connected && (
                  <button
                    type="button"
                    onClick={focusTerminal}
                    className="cursor-pointer rounded-md bg-accent px-2.5 py-1 font-medium text-[var(--accent-fg)]"
                  >
                    {observeOnly ? tr('接管并处理') : tr('跳到提示')}
                  </button>
                )}
                {needsAction && node.status === 'need_human' && onOpenInbox && (
                  <button
                    type="button"
                    onClick={onOpenInbox}
                    className="cursor-pointer rounded-md bg-accent px-2.5 py-1 font-medium text-[var(--accent-fg)]"
                  >
                    {tr('查看收件箱')}
                  </button>
                )}
                {!liveMode && node.status === 'working' && (
                  <button type="button" onClick={onCompleteTurnFlush} className="cursor-pointer text-accent">
                    {tr('模拟任务结束')}
                  </button>
                )}
                {!liveMode && (
                  <button type="button" onClick={onFlushQueuedSteer} className="cursor-pointer text-amber-600">
                    {tr('模拟立即发送')}
                  </button>
                )}
                <button
                  type="button"
                  aria-expanded={queueOpen}
                  onClick={() => setQueueOpen((open) => !open)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-hairline px-2 py-1 font-medium text-secondary hover:bg-elevated hover:text-primary"
                >
                  {queueOpen ? tr('收起消息') : tr('查看消息')}
                  <ChevronDown className={queueOpen ? 'size-3.5 rotate-180' : 'size-3.5'} />
                </button>
              </div>
            </div>
            {queueOpen && (
              <ol className="max-h-48 overflow-y-auto overscroll-contain divide-y divide-hairline border-t border-hairline bg-rail/50 px-3">
                {node.queuedMessages.map((message) => (
                  <li key={message.id} className="py-2">
                    <div className="flex items-center gap-2 text-[11px] text-secondary">
                      <span className="truncate font-medium text-primary">
                        {message.from === 'operator:superagent' ? 'Muho Bot'
                          : message.from === 'user:web' ? tr('工作台') : message.from}
                      </span>
                      <span className="tabular-nums">{message.timestamp}</span>
                      {message.status === 'delivering' ? (
                        <span className="ml-auto">{tr('发送中')}</span>
                      ) : onCancelMessage && (message.status === 'queued' || message.status === 'pending') && (
                        <button
                          type="button"
                          disabled={Boolean(cancellingMessageId)}
                          onClick={() => void onCancelMessage(message.id, missionId)}
                          className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 hover:bg-elevated hover:text-rose-600 disabled:opacity-50"
                        >
                          <Undo2 className="size-3.5" />
                          {cancellingMessageId === message.id ? tr('撤回中…') : tr('撤回')}
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-[12px] leading-relaxed text-primary [overflow-wrap:anywhere]">{message.text}</p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}

        {/* Bottom Quick-Command Bar: only rendered for Demo Pure Terminal; Agent Nodes & Live Terminals are full-bleed interactive PTYs */}
        {isTerminal && !liveMode && (
          <form
            onSubmit={handleSubmit}
            className="shrink-0 border-t border-hairline bg-surface px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              {!liveWsUrl && (
                <div className="inline-flex rounded-lg border border-hairline bg-elevated p-0.5 text-[11px] shrink-0">
                  <button
                    type="button"
                    onClick={() => setObserveOnly(true)}
                    title={tr('只读观察 (observe: true)，避免多端 PTY 尺寸冲突')}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium cursor-pointer ${
                      observeOnly ? 'bg-surface text-primary shadow-2xs' : 'text-secondary'
                    }`}
                  >
                    <Eye className="h-3 w-3" />
                    {tr('只读')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setObserveOnly(false)}
                    title={tr('接管 PTY 输入 (observe: false)')}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium cursor-pointer ${
                      !observeOnly
                        ? 'bg-emerald-500/18 text-emerald-700 dark:text-emerald-300'
                        : 'text-secondary'
                    }`}
                  >
                    <Keyboard className="h-3 w-3" />
                    {tr('输入')}
                  </button>
                </div>
              )}

              <input
                value={input}
                disabled={isDisconnected || isOffline || (!liveWsUrl && observeOnly)}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  !liveWsUrl && observeOnly
                    ? tr('只读观察中，切换「输入」可在终端直接打字或在此执行命令…')
                    : liveWsUrl && observeOnly
                      ? tr('快捷发送命令至 {0}（回车将自动接管并执行）…', nodeDisplayName(node))
                      : tr('输入命令至 {0}（或直接点击上方终端键入）…', nodeDisplayName(node))
                }
                className="flex-1 min-w-[180px] rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none disabled:opacity-50"
              />

              <div className="flex items-center gap-1 shrink-0">
                {[
                  { label: 'nvidia-smi', cmd: 'nvidia-smi' },
                  { label: 'tail', cmd: 'tail -n 20 logs/train.log' },
                  { label: '^C', cmd: 'Ctrl+C' },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    disabled={isDisconnected || isOffline}
                    onClick={() => {
                      if (!liveWsUrl) setObserveOnly(false);
                      sendLiveOrDemoTerminalCommand(item.cmd);
                    }}
                    className="rounded-md border border-hairline bg-elevated/60 px-2 py-1 font-mono-code text-[10.5px] text-secondary hover:bg-elevated hover:text-primary disabled:opacity-40 cursor-pointer"
                  >
                    {item.label}
                  </button>
                ))}
                <button
                  type="submit"
                  disabled={
                    !input.trim() ||
                    isDisconnected ||
                    isOffline ||
                    (!liveWsUrl && observeOnly)
                  }
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent hover:opacity-90 disabled:opacity-35 cursor-pointer"
                  title={tr('执行')}
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
