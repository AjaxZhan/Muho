import { tr } from '../i18n';
import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Compass,
  Cpu,
  FileDiff,
  GitFork,
  Kanban,
  Layers,
  ScrollText,
  Server,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { isTauriDesktop } from '../utils/desktopBridge';
import { isMacPlatform } from '../utils/terminalLinks';
import { ConsoleTab } from '../types/muho';

export const ONBOARDING_STORAGE_KEY = 'muho:onboarding:v1:completed';

export type OnboardingPhase = 'idle' | 'welcome' | 'tour';

export type OnboardingPlacement = 'right' | 'left' | 'bottom' | 'top' | 'bottom-right';

export interface OnboardingStepSpec {
  id: string;
  target: string;
  title: string;
  badge: string;
  description: string;
  tip?: string;
  placement: OnboardingPlacement;
  tab: ConsoleTab;
  requireLogPanel?: boolean;
  icon: React.ReactNode;
}

export const ONBOARDING_STEPS: readonly OnboardingStepSpec[] = [
  {
    id: 'mission',
    target: 'mission-list',
    get title() { return tr('Mission：项目级多 Agent 协作空间'); },
    get badge() { return tr('核心概念 1/9'); },
    get description() { return tr('左侧是 Mission 列表。每个 Mission 代表一个完整的研发或实验项目，把任务目标、跨机器的节点树、共享看板、代码改动和通信记录统一收拢在一起。'); },
    get tip() { return tr('现在展示的是纯前端「新手引导示例」，退出后会自动消失，不占磁盘。'); },
    placement: 'right',
    tab: 'topology',
    icon: <Layers className="h-4 w-4 text-accent" />,
  },
  {
    id: 'server',
    get target() { return isTauriDesktop() ? 'server-switcher' : 'mission-list'; },
    get title() { return tr('通过 SSH 连接远端 Muho Server'); },
    get badge() { return tr('远端连接 2/9'); },
    get description() { return tr('在 Muho 桌面端，点击左上角「本机」旁的「连接 SSH」，即可打开远端 Server 上已有的 Mission 和会话。已连接的 Server 可在同一位置切换。'); },
    get tip() { return tr('想在当前 Mission 里用另一台机器跑 Agent？在「设备」中添加执行机，再为节点选择它。'); },
    placement: 'right',
    tab: 'topology',
    icon: <Server className="h-4 w-4 text-accent" />,
  },
  {
    id: 'nodes',
    target: 'mission-node-tree',
    get title() { return tr('节点树：Agent 节点与纯终端'); },
    get badge() { return tr('核心概念 3/9'); },
    get description() { return tr('展开 Mission 可以看到它的节点树。每个节点对应本机或远端机器上的一个独立终端：既可以是 Claude / Codex 等 Agent 节点，也可以是跑训练脚本、看日志的纯终端节点。'); },
    get tip() {
      const mac = isMacPlatform();
      return tr(
        '树形父子关系定义了清晰的分工结构与默认向上汇报路径。按住 {0} 点击节点、右键节点或在终端按 {1}，可并排分屏同时对照多个 Agent。',
        mac ? '⌥' : 'Alt',
        mac ? '⌘D' : 'Ctrl+Alt+\\',
      );
    },
    placement: 'right',
    tab: 'topology',
    icon: <Cpu className="h-4 w-4 text-accent" />,
  },
  {
    id: 'topology',
    target: 'topology-canvas',
    get title() { return tr('拓扑：可视化跨机节点画布'); },
    get badge() { return tr('工作台 4/9'); },
    get description() { return tr('在拓扑画布里可以一眼看清所有节点的父子关系、所在机器与实时状态。点击任意节点卡片就会打开对应终端页签直接对话，也可以点「+」从该节点派生子节点。'); },
    placement: 'bottom-right',
    tab: 'topology',
    icon: <GitFork className="h-4 w-4 text-accent" />,
  },
  {
    id: 'activity',
    target: 'activity-feed',
    get title() { return tr('动态：实时全局进展流'); },
    get badge() { return tr('工作台 5/9'); },
    get description() { return tr('右侧「动态」面板实时聚合整个 Mission 的节点汇报、状态变更、代码改动与看板推进。不用逐个切换终端窗口，也能随时掌握团队整体进度。'); },
    get tip() { return tr('空间紧张时可随时点击右上角「动态」按钮收起或展开。'); },
    placement: 'left',
    tab: 'topology',
    requireLogPanel: true,
    icon: <Activity className="h-4 w-4 text-accent" />,
  },
  {
    id: 'kanban',
    target: 'console-main-content',
    get title() { return tr('看板：人与 Agent 共享的任务板'); },
    get badge() { return tr('协作视图 6/9'); },
    get description() { return tr('每个 Mission 内置一份共享看板（shared/kanban/）。你可以像普通项目一样建卡、排优先级和依赖关系，所有 Agent 节点也能通过 CLI 认领与推进状态，配合自动调度持续运转。'); },
    placement: 'bottom-right',
    tab: 'kanban',
    icon: <Kanban className="h-4 w-4 text-accent" />,
  },
  {
    id: 'files',
    target: 'console-main-content',
    get title() { return tr('文件与 Git 变更：共享区与实时提交一站查看'); },
    get badge() { return tr('协作视图 7/9'); },
    get description() { return tr('「文件」页签整合了公共 shared/ 共享区、各节点只读目录与实时 Git 变更（未提交、近期 Commits 与分支对比）。HTML、Markdown 与代码改动都可以直接在线预览并发送行级批注。'); },
    placement: 'bottom-right',
    tab: 'files',
    get tip() { return tr('将本机文件拖到 Agent 终端，Muho 会上传到该节点的执行机，并在光标处插入路径。'); },
    icon: <FileDiff className="h-4 w-4 text-accent" />,
  },
  {
    id: 'audit',
    target: 'console-main-content',
    get title() { return tr('通信：跨节点消息与投递账本'); },
    get badge() { return tr('协作视图 8/9'); },
    get description() { return tr('「通信」页签完整记录了节点之间的委派、汇报、平级协作与状态感知排队过程——当目标 Agent 正在执行工具调用时，消息会自动排队，待空闲后无损投递，不打断思路。'); },
    placement: 'bottom-right',
    tab: 'audit',
    icon: <ScrollText className="h-4 w-4 text-accent" />,
  },
  {
    id: 'operator',
    target: 'operator-nav',
    get title() { return tr('Muho Bot：全局总管（⌘J）'); },
    get badge() { return tr('开始使用 9/9'); },
    get description() { return tr('日常使用无需记忆复杂命令——打开「Muho Bot」，直接用自然语言告诉全局总管你想做什么，它就能帮你建 Mission、拆节点树、连远端机器并全程跟进。'); },
    get tip() { return tr('点击左下角的灯泡查看使用技巧，点击指南针重温新手引导。'); },
    placement: 'right',
    tab: 'topology',
    icon: <Sparkles className="h-4 w-4 text-accent" />,
  },
];

export function hasCompletedOnboarding(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

interface OnboardingWelcomeModalProps {
  onStartTour: () => void;
  onSkip: () => void;
}

export const OnboardingWelcomeModal: React.FC<OnboardingWelcomeModalProps> = ({
  onStartTour,
  onSkip,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onSkip();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onStartTour();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onStartTour, onSkip]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr('欢迎来到 Muho')}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4 muho-onboarding-fade-in"
    >
      <div className="relative w-full max-w-[540px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-strong bg-surface shadow-2xl muho-onboarding-scale-in">
        {/* Top Close */}
        <button
          type="button"
          onClick={onSkip}
          title={tr('跳过引导 (Esc)')}
          className="absolute right-3.5 top-3.5 z-10 flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Animated Mini Topology Hero Stage */}
        <div className="relative overflow-hidden border-b border-hairline bg-rail px-6 pt-7 pb-6 select-none">
          {/* Subtle dot grid */}
          <div
            className="pointer-events-none absolute inset-0 opacity-65"
            style={{
              backgroundImage: 'radial-gradient(var(--flow-dot) 1.25px, transparent 1.25px)',
              backgroundSize: '18px 18px',
            }}
          />

          <div className="relative mx-auto flex max-w-[420px] flex-col items-center">
            {/* Animated SVG Tree + Flowing Packets */}
            <div className="relative w-full h-[156px]">
              <svg
                viewBox="0 0 420 156"
                fill="none"
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-hidden="true"
              >
                {/* Static subtle structural curves */}
                <path
                  d="M210 56 C210 84, 108 74, 108 102"
                  stroke="var(--border-strong)"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
                <path
                  d="M210 56 C210 84, 312 74, 312 102"
                  stroke="var(--border-strong)"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
                {/* Animated flowing signal pulses */}
                <path
                  d="M210 56 C210 84, 108 74, 108 102"
                  stroke="var(--accent)"
                  strokeWidth="2"
                  strokeDasharray="6 14"
                  strokeLinecap="round"
                  className="muho-tour-flow-line"
                />
                <path
                  d="M210 56 C210 84, 312 74, 312 102"
                  stroke="var(--accent)"
                  strokeWidth="2"
                  strokeDasharray="6 14"
                  strokeLinecap="round"
                  className="muho-tour-flow-line-delayed"
                />
              </svg>

              {/* Root Node: Lead Agent */}
              <div className="absolute left-1/2 top-1 -translate-x-1/2">
                <div
                  className="muho-tour-node-pop flex items-center gap-2.5 rounded-xl border border-strong bg-surface px-3.5 py-2 shadow-sm whitespace-nowrap"
                  style={{ animationDelay: '60ms' }}
                >
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-500" />
                  </span>
                  <div className="text-left leading-tight">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-primary">
                      <Sparkles className="h-3 w-3 text-accent" />
                      <span>{tr('主控架构师')}</span>
                    </div>
                    <div className="mt-0.5 font-mono-code text-[10px] text-muted">
                      {tr('local · Agent 节点')}
                    </div>
                  </div>
                </div>
              </div>

              {/* Left Child: Worker Agent */}
              <div
                className="muho-tour-node-pop absolute left-[18px] sm:left-[28px] bottom-1 flex items-center gap-2 rounded-xl border border-hairline bg-surface px-3 py-2 shadow-xs"
                style={{ animationDelay: '180ms' }}
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                <div className="text-left leading-tight">
                  <div className="flex items-center gap-1 text-[12px] font-medium text-primary">
                    <Cpu className="h-3 w-3 text-blue-500" />
                    <span>{tr('接口开发')}</span>
                  </div>
                  <div className="mt-0.5 font-mono-code text-[10px] text-muted">
                    local · Worktree
                  </div>
                </div>
              </div>

              {/* Right Child: Remote Pure Terminal */}
              <div
                className="muho-tour-node-pop absolute right-[18px] sm:right-[28px] bottom-1 flex items-center gap-2 rounded-xl border border-hairline bg-surface px-3 py-2 shadow-xs"
                style={{ animationDelay: '280ms' }}
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-sky-500 animate-pulse" />
                <div className="text-left leading-tight">
                  <div className="flex items-center gap-1 text-[12px] font-medium text-primary">
                    <Terminal className="h-3 w-3 text-violet-500" />
                    <span>{tr('远端评测终端')}</span>
                  </div>
                  <div className="mt-0.5 font-mono-code text-[10px] text-muted">
                    {tr('gpu-01 · 纯终端')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Welcome Copy & Concept Strip */}
        <div className="px-6 py-5">
          <div className="flex items-center gap-2.5">
            <img
              src="/muho-mark.svg"
              alt="Muho"
              className="h-7 w-7 rounded-lg shadow-2xs"
              draggable={false}
            />
            <div>
              <h2 className="text-[17px] font-semibold tracking-tight text-primary">
                {tr('欢迎使用 Muho')}
              </h2>
              <p className="text-[12.5px] text-secondary">
                {tr('跨机器多 Agent 协作总控台 · 用 1 分钟通过交互示例熟悉核心概念')}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 text-[12px]">
            <div className="flex items-center gap-2 rounded-lg border border-hairline bg-elevated/45 px-3 py-2 text-secondary">
              <Layers className="h-3.5 w-3.5 shrink-0 text-accent" />
              <span>{tr('Mission 与跨机节点树')}</span>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-hairline bg-elevated/45 px-3 py-2 text-secondary">
              <Server className="h-3.5 w-3.5 shrink-0 text-accent" />
              <span>{tr('桌面端可通过 SSH 连接远端 Muho Server')}</span>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-hairline bg-elevated/45 px-3 py-2 text-secondary">
              <Kanban className="h-3.5 w-3.5 shrink-0 text-accent" />
              <span>{tr('共享看板与代码改动审查')}</span>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-hairline bg-elevated/45 px-3 py-2 text-secondary">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
              <span>{tr('节点通信账本与 Muho Bot')}</span>
            </div>
          </div>

          <div className="mt-5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onSkip}
              className="rounded-lg px-3 py-2 text-[13px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              {tr('先自己看看')}
            </button>
            <button
              type="button"
              onClick={onStartTour}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Compass className="h-4 w-4" />
              <span>{tr('开始交互引导')}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface OnboardingSpotlightOverlayProps {
  stepIndex: number;
  onStepChange: (nextIndex: number) => void;
  onFinish: (options?: { openOperator?: boolean }) => void;
}

const POPOVER_WIDTH = 356;
const POPOVER_ESTIMATED_HEIGHT = 232;
const VIEWPORT_MARGIN = 16;

function computePopoverStyle(
  rect: SpotlightRect | null,
  placement: OnboardingPlacement,
): React.CSSProperties {
  if (typeof window === 'undefined') {
    return { top: 80, left: 80, width: POPOVER_WIDTH };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(POPOVER_WIDTH, vw - VIEWPORT_MARGIN * 2);

  if (!rect) {
    return {
      top: Math.max(VIEWPORT_MARGIN, Math.round((vh - POPOVER_ESTIMATED_HEIGHT) / 2)),
      left: Math.max(VIEWPORT_MARGIN, Math.round((vw - width) / 2)),
      width,
    };
  }

  let top = VIEWPORT_MARGIN;
  let left = VIEWPORT_MARGIN;
  const gap = 14;

  if (placement === 'right') {
    left = rect.left + rect.width + gap;
    top = rect.top + Math.min(24, rect.height * 0.15);
    if (left + width > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, rect.left - width - gap);
    }
  } else if (placement === 'left') {
    left = rect.left - width - gap;
    top = rect.top + Math.min(36, rect.height * 0.15);
    if (left < VIEWPORT_MARGIN) {
      left = Math.min(vw - width - VIEWPORT_MARGIN, rect.left + rect.width + gap);
    }
  } else if (placement === 'top') {
    left = rect.left + (rect.width - width) / 2;
    top = rect.top - POPOVER_ESTIMATED_HEIGHT - gap;
  } else if (placement === 'bottom-right') {
    // Float crisply near the bottom-right corner inside/over a full workspace canvas
    left = Math.min(rect.left + rect.width - width - 20, vw - width - VIEWPORT_MARGIN);
    top = Math.min(rect.top + rect.height - POPOVER_ESTIMATED_HEIGHT - 20, vh - POPOVER_ESTIMATED_HEIGHT - 44);
  } else {
    left = rect.left + (rect.width - width) / 2;
    top = rect.top + rect.height + gap;
  }

  // Clamp strictly inside viewport
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - width - VIEWPORT_MARGIN));
  top = Math.max(VIEWPORT_MARGIN + 44, Math.min(top, vh - POPOVER_ESTIMATED_HEIGHT - 20));

  return {
    top: Math.round(top),
    left: Math.round(left),
    width,
  };
}

export const OnboardingSpotlightOverlay: React.FC<OnboardingSpotlightOverlayProps> = ({
  stepIndex,
  onStepChange,
  onFinish,
}) => {
  const clampedIndex = Math.max(0, Math.min(stepIndex, ONBOARDING_STEPS.length - 1));
  const step = ONBOARDING_STEPS[clampedIndex] ?? ONBOARDING_STEPS[0]!;
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === ONBOARDING_STEPS.length - 1;

  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);

  const measureTarget = useCallback(() => {
    if (typeof document === 'undefined') return;
    const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    if (!el) {
      setTargetRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      setTargetRect(null);
      return;
    }
    const pad = step.placement === 'bottom-right' ? 4 : 6;
    const top = Math.max(4, r.top - pad);
    const left = Math.max(4, r.left - pad);
    const width = Math.min(window.innerWidth - left - 4, r.width + pad * 2);
    const height = Math.min(window.innerHeight - top - 4, r.height + pad * 2);
    setTargetRect({ top, left, width, height });
  }, [step.target, step.placement]);

  useLayoutEffect(() => {
    measureTarget();
    // Re-measure across the first few frames as tabs/panels settle into place
    const raf1 = window.requestAnimationFrame(measureTarget);
    const t1 = window.setTimeout(measureTarget, 80);
    const t2 = window.setTimeout(measureTarget, 240);

    const onResize = () => measureTarget();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);

    let observer: ResizeObserver | null = null;
    const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureTarget);
      observer.observe(el);
    }

    return () => {
      window.cancelAnimationFrame(raf1);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
      observer?.disconnect();
    };
  }, [measureTarget, step.target]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onFinish();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        if (isLast) {
          onFinish();
        } else {
          onStepChange(clampedIndex + 1);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (!isFirst) {
          onStepChange(clampedIndex - 1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clampedIndex, isFirst, isLast, onStepChange, onFinish]);

  const popoverStyle = computePopoverStyle(targetRect, step.placement);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr('新手引导：{0}', step.title)}
      className="fixed inset-0 z-[70] select-none"
    >
      {/* Click-blocking transparent shield so users don't accidentally mutate sandbox controls */}
      <div className="fixed inset-0" />

      {/* Top Sandbox Status Pill */}
      <div className="fixed top-2.5 left-1/2 -translate-x-1/2 z-[74] flex items-center gap-2.5 rounded-full border border-strong bg-surface/95 px-3.5 py-1.5 text-[12px] shadow-lg backdrop-blur-xs">
        <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
        <span className="font-medium text-primary">{tr('新手引导示例模式')}</span>
        <span className="hidden sm:inline text-muted">{tr('· 纯前端只读，退出后自动恢复')}</span>
        <button
          type="button"
          onClick={() => onFinish()}
          className="ml-1 rounded-full bg-elevated px-2.5 py-0.5 text-[11.5px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
        >
          {tr('退出引导')}
        </button>
      </div>

      {/* Spotlight Cutout Ring + Dim Backdrop */}
      {targetRect ? (
        <div
          style={{
            top: targetRect.top,
            left: targetRect.left,
            width: targetRect.width,
            height: targetRect.height,
            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.56)',
          }}
          className="pointer-events-none fixed z-[71] rounded-xl ring-2 ring-[var(--accent)] transition-all duration-300 ease-out"
        />
      ) : (
        <div className="pointer-events-none fixed inset-0 z-[71] bg-black/55" />
      )}

      {/* Floating Tour Popover Card */}
      <div
        key={step.id}
        style={popoverStyle}
        className="fixed z-[73] rounded-2xl border border-strong bg-surface p-4 shadow-2xl transition-all duration-300 ease-out muho-onboarding-step-in"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft">
              {step.icon}
            </span>
            <div className="min-w-0">
              <div className="text-[11px] font-mono-code text-muted">{step.badge}</div>
              <h3 className="text-[14.5px] font-semibold text-primary leading-snug">
                {step.title}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onFinish()}
            title={tr('退出引导 (Esc)')}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Description */}
        <p className="mt-3 text-[13px] leading-relaxed text-secondary">
          {step.description}
        </p>

        {step.tip && (
          <div className="mt-2.5 rounded-lg border border-hairline bg-elevated/55 px-2.5 py-2 text-[11.5px] leading-relaxed text-secondary">
            {step.tip}
          </div>
        )}

        {/* Step Dots */}
        <div className="mt-3.5 flex items-center gap-1">
          {ONBOARDING_STEPS.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onStepChange(idx)}
              title={`${idx + 1}. ${s.title}`}
              className={`h-1.5 rounded-full transition-all cursor-pointer ${
                idx === clampedIndex
                  ? 'w-5 bg-[var(--accent)]'
                  : idx < clampedIndex
                    ? 'w-2 bg-[var(--accent)]/45'
                    : 'w-2 bg-[var(--border-strong)] hover:bg-muted'
              }`}
            />
          ))}
        </div>

        {/* Footer Controls */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-hairline pt-3">
          <div className="flex items-center gap-1">
            {!isFirst ? (
              <button
                type="button"
                onClick={() => onStepChange(clampedIndex - 1)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[12.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{tr('上一步')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onFinish()}
                className="inline-flex h-8 items-center rounded-lg px-2 text-[12.5px] text-muted hover:text-primary transition-colors cursor-pointer"
              >
                {tr('跳过')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {isLast ? (
              <>
                <button
                  type="button"
                  onClick={() => onFinish({ openOperator: true })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-strong bg-surface px-3 text-[12.5px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                  <span>{tr('打开 Muho Bot')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onFinish()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <span>{tr('开始使用')}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => onStepChange(clampedIndex + 1)}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
              >
                <span>{tr('下一步')}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
