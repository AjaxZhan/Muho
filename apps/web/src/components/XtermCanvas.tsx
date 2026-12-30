import { tr } from '../i18n';
import { HARNESS_CLIENTS, HARNESS_UI_META } from '../config/harnesses';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Terminal, ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { AlertCircle, BookMarked, Check, ExternalLink, FileUp, Network, Paperclip, Sparkles, X } from 'lucide-react';
import { hasSeenHint, rememberHint, useFirstHint } from '../utils/workbenchTips';
import { daemonApi } from '../api/daemonClient';
import { DAEMON_RECONNECTED_EVENT } from '../utils/daemonConnection';
import { resolveTerminalPathToMissionFile } from '../utils/fileSandbox';
import { openHtmlInBrowser, readTerminalHtml, terminalHtmlPath } from '../utils/openHtml';
import {
  buildLocalhostForwardUrl,
  getCachedDesktopBridge,
  getRuntimeServerDisplayName,
  getStableWindowId,
  hasDesktopCapability,
  invokeListPortForwards,
  invokeLocalClipboardReadImage,
  invokeLocalClipboardWrite,
  invokeLocalOpenPath,
  invokeLocalOpenUrl,
  invokeStartPortForward,
  invokeSwitchServer,
  isRemoteServerContext,
  isTauriDesktop,
  parseLoopbackHttpUrl,
  waitForDesktopBridge,
} from '../utils/desktopBridge';
import {
  KittyApcStreamSplitter,
  KittyGraphicsController,
} from '../utils/kittyGraphics';
import {
  ActiveHoverLinkInfo,
  computeLinksForBufferLine,
  documentLinksInRow,
  documentTitleAtCell,
  LinkLineSegment,
  createTerminalLinkProvider,
  terminalLinkAtCell,
  formatLinkDisplay,
  installMultiLineOscLinkProvider,
  isAllowedOsc8Uri,
  isCodexFileLink,
  isLinkOpenModifier,
  isMacPlatform,
} from '../utils/terminalLinks';
import {
  GlossaryTriggerModifier,
  MuhoNode,
  TerminalLine,
  TerminalTermCapture,
  ThemeId,
} from '../types/muho';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

async function fetchCodexLinks(missionId: string, nodeId: string, tail: number, signal: AbortSignal) {
  const [turns, { codexDocumentLinks }] = await Promise.all([
    daemonApi.fetchNodeSession(missionId, nodeId, tail, signal),
    import('../utils/codexDocumentLinks'),
  ]);
  return codexDocumentLinks(turns);
}

export const CODEX_LINK_PREFETCH_DEBOUNCE_MS = 250;

export function makeCodexPrefetchKey(
  missionId: string,
  nodeId: string,
  sessionId?: string | null,
): string {
  return `${missionId}\0${nodeId}\0${sessionId ?? ''}`;
}

export function shouldTriggerCodexTurnPrefetch(
  hadWorkingSincePrefetch: boolean,
  status: MuhoNode['status'],
): boolean {
  return hadWorkingSincePrefetch && (status === 'idle' || status === 'done');
}

export type CodexLinkPrefetchFn = (
  missionId: string,
  nodeId: string,
  tail: number,
  signal: AbortSignal,
) => Promise<Map<string, string>>;

interface CodexPrefetchEntry {
  missionId: string;
  nodeId: string;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  inFlight: Promise<void> | null;
  controller: AbortController | null;
  pendingTrailing: boolean;
  subscribers: Set<(links: Map<string, string>) => void>;
}

/**
 * Debounces and coalesces concurrent 40-turn Codex document-link prefetches across
 * rapid status/visibility transitions and split panes sharing `(missionId, nodeId, sessionId)`.
 * If an active subscriber triggers a new turn boundary while a fetch is in flight, schedules
 * one trailing refresh after completion rather than aborting or fanning out concurrent requests.
 */
export class CodexLinkPrefetchCoordinator {
  private readonly entries = new Map<string, CodexPrefetchEntry>();
  private readonly fetchLinks: CodexLinkPrefetchFn;
  private readonly debounceMs: number;
  private readonly tail: number;

  constructor(options?: {
    fetchLinks?: CodexLinkPrefetchFn;
    debounceMs?: number;
    tail?: number;
  }) {
    this.fetchLinks = options?.fetchLinks ?? fetchCodexLinks;
    this.debounceMs = options?.debounceMs ?? CODEX_LINK_PREFETCH_DEBOUNCE_MS;
    this.tail = options?.tail ?? 40;
  }

  request(
    missionId: string,
    nodeId: string,
    sessionId: string | null | undefined,
    subscriber: (links: Map<string, string>) => void,
  ): string {
    const key = makeCodexPrefetchKey(missionId, nodeId, sessionId);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        missionId,
        nodeId,
        debounceTimer: null,
        inFlight: null,
        controller: null,
        pendingTrailing: false,
        subscribers: new Set(),
      };
      this.entries.set(key, entry);
    }
    const wasSubscribed = entry.subscribers.has(subscriber);
    entry.subscribers.add(subscriber);

    if (entry.inFlight) {
      if (wasSubscribed) {
        entry.pendingTrailing = true;
      }
      return key;
    }

    if (!wasSubscribed && entry.debounceTimer !== null) {
      return key;
    }

    this.scheduleDebouncedFetch(key, entry);
    return key;
  }

  unsubscribe(key: string, subscriber: (links: Map<string, string>) => void): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.subscribers.delete(subscriber);
    if (entry.subscribers.size > 0) return;

    if (entry.debounceTimer !== null) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.controller) {
      entry.controller.abort();
      entry.controller = null;
    }
    entry.pendingTrailing = false;
    this.entries.delete(key);
  }

  private scheduleDebouncedFetch(key: string, entry: CodexPrefetchEntry): void {
    if (entry.debounceTimer !== null) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      this.startFetch(key, entry);
    }, this.debounceMs);
  }

  private startFetch(key: string, entry: CodexPrefetchEntry): void {
    if (this.entries.get(key) !== entry || entry.subscribers.size === 0 || entry.inFlight) {
      return;
    }
    const ctrl = new AbortController();
    entry.controller = ctrl;
    const run = this.fetchLinks(entry.missionId, entry.nodeId, this.tail, ctrl.signal)
      .then((links) => {
        if (ctrl.signal.aborted || this.entries.get(key) !== entry) return;
        for (const sub of entry.subscribers) {
          sub(links);
        }
      })
      .catch(() => {
        // A click can retry a missing or late session mirror (200-turn fallback).
      })
      .finally(() => {
        if (entry.controller === ctrl) {
          entry.controller = null;
        }
        if (entry.inFlight === run) {
          entry.inFlight = null;
        }
        if (this.entries.get(key) !== entry) return;
        if (entry.subscribers.size === 0) {
          this.entries.delete(key);
          return;
        }
        if (entry.pendingTrailing) {
          entry.pendingTrailing = false;
          this.scheduleDebouncedFetch(key, entry);
        }
      });
    entry.inFlight = run;
  }
}

const sharedCodexLinkPrefetch = new CodexLinkPrefetchCoordinator();

function decodeBase64ToUtf8(b64: string): string | null {
  try {
    const cleaned = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (cleaned.length % 4)) % 4;
    const padded = padLen > 0 ? cleaned + '='.repeat(padLen) : cleaned;
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return UTF8_DECODER.decode(bytes);
  } catch {
    return null;
  }
}

function execCommandCopyFallback(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const activeEl = document.activeElement as HTMLElement | null;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  document.body.removeChild(ta);
  if (activeEl && typeof activeEl.focus === 'function') {
    activeEl.focus({ preventScroll: true });
  }
  return copied;
}

async function copyTextToClipboard(
  text: string,
  options?: { allowDaemonFallback?: boolean; allowExecCommandFallback?: boolean },
): Promise<boolean> {
  // ADR-0010 D3 §3: In Desktop mode, prefer Tauri native local clipboard first (never pollute remote Server pbcopy)
  if (isTauriDesktop()) {
    const wroteNative = await invokeLocalClipboardWrite(text);
    if (wroteNative) return true;
  }
  const canUseAsyncClipboard =
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.writeText === 'function' &&
    (typeof window === 'undefined' || window.isSecureContext !== false);
  // In non-secure HTTP browser contexts, run execCommand synchronously before any await
  // expires the transient user gesture activation.
  if (
    !canUseAsyncClipboard &&
    options?.allowExecCommandFallback !== false &&
    execCommandCopyFallback(text)
  ) {
    return true;
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand / local daemon pbcopy
    }
  }
  if (options?.allowExecCommandFallback !== false && execCommandCopyFallback(text)) {
    return true;
  }
  // Strictly forbid remote Server clipboard fallback when connected to a remote Muho Server
  if (options?.allowDaemonFallback && !isRemoteServerContext()) {
    try {
      await daemonApi.writeClipboard(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export interface XtermCanvasHandle {
  /** Sends raw bytes/keystrokes over the active live PTY WebSocket (takes over first if needed). */
  sendRaw: (data: string) => boolean;
  takeControl: () => void;
  chooseFiles: () => void;
  focus: (options?: { scrollToBottom?: boolean }) => void;
}

export interface PtyPresentationState {
  ready: boolean;
  attachedTerminal: string | null;
  atBottom: boolean;
}

interface XtermCanvasProps {
  missionId?: string;
  node: MuhoNode;
  theme: ThemeId;
  visible?: boolean;
  connected?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  bannerSubtitle?: string;
  /** When set, attaches to a real Central Daemon `/ws/nodes/:nid/terminal` PTY WebSocket. */
  liveWsUrl?: string;
  onModeSync?: (observe: boolean) => void;
  onWsStatusChange?: (status: 'idle' | 'connecting' | 'connected' | 'closed' | 'error') => void;
  /** Reports exact attached terminal address, initial render readiness, and viewport scroll position. */
  onPtyPresentationChange?: (state: PtyPresentationState) => void;
  /** Fired on genuine user keyboard/paste/IME input (excluding terminal focus/query replies). */
  onUserInteraction?: () => void;
  onBlockedInput?: () => void;
  onSubmitInput: (text: string) => void;
  onInterrupt?: () => void;
  /** Muho Glossary: hold-key + drag selection capture & context slicing */
  glossaryEnabled?: boolean;
  glossaryTrigger?: GlossaryTriggerModifier;
  glossaryContextLines?: number;
  onCaptureGlossaryTerm?: (capture: TerminalTermCapture) => void;
  /** ADR-0012: Intercepts clicked file paths inside the node/shared sandbox to open in the built-in Files viewer. */
  onOpenPathInFiles?: (target: string, fallbackTarget?: string) => boolean;
}

function matchesGlossaryModifier(ev: MouseEvent, trigger: GlossaryTriggerModifier): boolean {
  switch (trigger) {
    case 'meta':
      return ev.metaKey;
    case 'alt':
      return ev.altKey;
    case 'shift':
      return ev.shiftKey;
    case 'meta+alt':
      return ev.metaKey && ev.altKey;
  }
}

export function formatGlossaryModifierLabel(trigger: GlossaryTriggerModifier): string {
  switch (trigger) {
    case 'meta':
      return '⌘ Cmd';
    case 'alt':
      return '⌥ Option';
    case 'shift':
      return '⇧ Shift';
    case 'meta+alt':
      return '⌘+⌥';
  }
}

function extractSelectionContext(term: Terminal, contextLines: number): string {
  if (contextLines <= 0) return '';
  const buf = term.buffer?.active;
  if (!buf) return '';
  const pos = term.getSelectionPosition();
  const totalLines = buf.length;
  if (totalLines <= 0) return '';

  let startRow: number;
  let endRow: number;
  if (pos) {
    const minY = Math.min(pos.start.y, pos.end.y);
    const maxY = Math.max(pos.start.y, pos.end.y);
    startRow = Math.max(0, minY - contextLines);
    endRow = Math.min(totalLines - 1, maxY + contextLines);
  } else {
    const cursorAbs = buf.baseY + buf.cursorY;
    startRow = Math.max(0, cursorAbs - contextLines);
    endRow = Math.min(totalLines - 1, cursorAbs + contextLines);
  }

  const merged: string[] = [];
  for (let row = startRow; row <= endRow; row += 1) {
    const line = buf.getLine(row);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && merged.length > 0) {
      merged[merged.length - 1] += text;
    } else {
      merged.push(text);
    }
  }

  while (merged.length > 0 && (merged[0] ?? '').trim() === '') merged.shift();
  while (merged.length > 0 && (merged[merged.length - 1] ?? '').trim() === '') merged.pop();
  return merged.join('\n').slice(0, 3500);
}

const obsidianTerminal: ITheme = {
  background: '#0c0e13',
  foreground: '#e5e7eb',
  cursor: '#818cf8',
  cursorAccent: '#0c0e13',
  selectionBackground: 'rgba(99, 102, 241, 0.28)',
  black: '#1f2430',
  red: '#f87171',
  green: '#34d399',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#cbd5e1',
  brightBlack: '#6b7280',
  brightRed: '#fb7185',
  brightGreen: '#4ade80',
  brightYellow: '#fcd34d',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#f8fafc',
};

const porcelainTerminal: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(59, 91, 219, 0.16)',
  black: '#24292f',
  red: '#cf222e',
  green: '#1a7f37',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#0e7490',
  white: '#6e7781',
  brightBlack: '#8c959f',
  brightRed: '#e11d48',
  brightGreen: '#059669',
  brightYellow: '#b45309',
  brightBlue: '#2563eb',
  brightMagenta: '#7c3aed',
  brightCyan: '#0891b2',
  brightWhite: '#1f2328',
};

const XTERM_THEMES: Record<ThemeId, ITheme> = {
  porcelain: porcelainTerminal,
  'frost-light': {
    ...porcelainTerminal,
    cursor: '#2463ac',
    selectionBackground: 'rgba(52, 126, 208, 0.19)',
  },
  paper: {
    background: '#fcfaf5',
    foreground: '#26221c',
    cursor: '#1f7a68',
    cursorAccent: '#fcfaf5',
    selectionBackground: 'rgba(31, 122, 104, 0.16)',
    black: '#26221c',
    red: '#c2362b',
    green: '#1f7a68',
    yellow: '#a16207',
    blue: '#2563eb',
    magenta: '#7e3af2',
    cyan: '#0f766e',
    white: '#78716c',
    brightBlack: '#9c9284',
    brightRed: '#dc2626',
    brightGreen: '#15803d',
    brightYellow: '#b45309',
    brightBlue: '#1d4ed8',
    brightMagenta: '#6d28d9',
    brightCyan: '#0d9488',
    brightWhite: '#26221c',
  },
  obsidian: obsidianTerminal,
  frost: {
    ...obsidianTerminal,
    background: '#0e1115',
    cursorAccent: '#0e1115',
    cursor: '#b5ddf4',
    selectionBackground: 'rgba(141, 201, 235, 0.25)',
  },
  espresso: {
    background: '#14110f',
    foreground: '#ece5dd',
    cursor: '#d99352',
    cursorAccent: '#14110f',
    selectionBackground: 'rgba(217, 147, 82, 0.26)',
    black: '#241f1c',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#e0a469',
    blue: '#7aa2f7',
    magenta: '#c4a7e7',
    cyan: '#56b6c2',
    white: '#c9bfb5',
    brightBlack: '#7a7067',
    brightRed: '#fb7185',
    brightGreen: '#6ee7b7',
    brightYellow: '#f0b97a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#f7f2ec',
  },
  nordic: {
    background: '#101620',
    foreground: '#e2e8f0',
    cursor: '#56b6c2',
    cursorAccent: '#101620',
    selectionBackground: 'rgba(86, 182, 194, 0.26)',
    black: '#1e293b',
    red: '#fb7185',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#56b6c2',
    white: '#cbd5e1',
    brightBlack: '#64748b',
    brightRed: '#fda4af',
    brightGreen: '#86efac',
    brightYellow: '#fde047',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#f8fafc',
  },
};

export function getXtermDisplayFacts(theme: ThemeId): {
  fg: string;
  bg: string;
  cursor: string;
} {
  const t = XTERM_THEMES[theme] ?? XTERM_THEMES.porcelain;
  return {
    fg: t.foreground ?? '#1f2328',
    bg: t.background ?? '#ffffff',
    cursor: t.cursor ?? '#1f2328',
  };
}

function measureXtermCellCssSize(term: Terminal): { width: number; height: number } {
  const screen = term.element?.querySelector('.xterm-screen') as HTMLElement | null;
  if (screen && term.cols > 0 && term.rows > 0) {
    const rect = screen.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return {
        width: rect.width / term.cols,
        height: rect.height / term.rows,
      };
    }
  }
  const fontSize = typeof term.options.fontSize === 'number' ? term.options.fontSize : 13.5;
  const lineHeight = typeof term.options.lineHeight === 'number' ? term.options.lineHeight : 1.45;
  return {
    width: fontSize * 0.6,
    height: fontSize * lineHeight,
  };
}

function measureXtermCellDeviceSize(term: Terminal): [number, number] | undefined {
  const css = measureXtermCellCssSize(term);
  if (css.width <= 0 || css.height <= 0) return undefined;
  const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  return [Math.max(2, Math.round(css.width * dpr)), Math.max(2, Math.round(css.height * dpr))];
}

// ANSI helpers
const RST = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[90m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const MAGENTA = '\x1b[35m';
const CYAN = '\x1b[36m';
const B_BLUE = '\x1b[94m';
const B_GREEN = '\x1b[92m';
const B_YELLOW = '\x1b[93m';
const B_MAGENTA = '\x1b[95m';
const B_WHITE = '\x1b[97m';

const CLIENT_TITLE: Record<string, { label: string; cmd: string; accent: string }> = Object.fromEntries(
  HARNESS_CLIENTS.map((id) => {
    const m = HARNESS_UI_META[id];
    return [id, { label: m.terminalLabel, cmd: m.cmd, accent: m.accentAnsi }];
  }),
);

function rule(cols: number): string {
  const len = Math.max(28, Math.min(cols - 2, 92));
  return `${DIM}${'─'.repeat(len)}${RST}`;
}

function writeBanner(term: Terminal, node: MuhoNode, bannerSubtitle?: string) {
  const cols = term.cols || 84;
  const cwd = node.workspace.effectivePath ?? node.workspace.path;
  const firstTime = node.terminalLines[0]?.time ?? '14:00:00';

  if (node.agent) {
    const meta = CLIENT_TITLE[node.agent.client] ?? {
      label: node.agent.client,
      cmd: node.agent.client,
      accent: B_BLUE,
    };
    const model = node.agent.config?.model ?? 'default';
    const effort = node.agent.config?.effort ?? 'default';
    const hasSession = Boolean(node.agent.sessionId && node.agent.sessionId !== 'pending');
    const hostPrefix =
      node.hc.machine === 'local' ? '' : `${CYAN}${node.hc.machine}${RST}${DIM}:${RST}`;

    term.writeln(`${B_BLUE}${BOLD}▸ ${hostPrefix}${B_BLUE}${cwd}${RST}  ${DIM}${firstTime}${RST}`);
    term.writeln(
      `${GREEN}❯${RST} ${BOLD}${meta.cmd}${hasSession ? ` (session ${node.agent.sessionId})` : ''}${RST} ${DIM}model=${model} effort=${effort}${RST}`
    );
    term.writeln('');

    // Clean Herdr-like CLI header block
    const subtitle =
      bannerSubtitle ??
      `hc-core managed pane (${node.hc.space}/${node.hc.tag}/${node.hc.paneId ?? 'closed'})`;
    term.writeln(
      `  ${meta.accent}${BOLD}${meta.label}${RST} ${DIM}· ${subtitle}${RST}`
    );
    term.writeln(
      `  ${DIM}node:${RST} ${B_WHITE}${BOLD}${node.id}${RST}   ${DIM}model:${RST} ${model} (${effort})   ${DIM}session:${RST} ${CYAN}${hasSession ? node.agent.sessionId : tr('未绑定（将新建会话）')}${RST}`
    );
    term.writeln(`  ${DIM}role:${RST} ${node.agent.role}`);
    term.writeln('');
    term.writeln(rule(cols));
  } else {
    term.writeln(
      `${B_BLUE}${BOLD}▸ ${CYAN}${node.hc.machine}${RST}${DIM}:${RST}${B_BLUE}${cwd}${RST}  ${DIM}${firstTime}${RST}`
    );
    term.writeln(
      `${GREEN}❯${RST} ${BOLD}hc attach ${node.hc.machine}:${node.hc.space}/${node.hc.tag}/${node.hc.paneId ?? 'closed'}${RST} ${DIM}--history 500${RST}`
    );
    term.writeln(
      `  ${MAGENTA}${BOLD}Pure Terminal PTY${RST} ${DIM}(agent: null · keep=true · outlive_parent=true)${RST}`
    );
    if (node.workspace.inheritFrom) {
      term.writeln(
        `  ${DIM}worktree inherited from:${RST} ${CYAN}${node.workspace.inheritFrom}${RST}`
      );
    }
    term.writeln(rule(cols));
  }
}

function writeTerminalLine(term: Terminal, line: TerminalLine, cols: number) {
  const parts = line.text.split('\n');
  switch (line.kind) {
    case 'human': {
      term.writeln('');
      term.writeln(rule(cols));
      parts.forEach((p, idx) => {
        if (idx === 0) {
          term.writeln(`${B_YELLOW}${BOLD}› ${p}${RST}`);
        } else {
          term.writeln(`  ${YELLOW}${p}${RST}`);
        }
      });
      term.writeln(rule(cols));
      break;
    }
    case 'agent': {
      term.writeln('');
      parts.forEach((p, idx) => {
        if (idx === 0) {
          term.writeln(`${B_BLUE}●${RST} ${p}`);
        } else {
          term.writeln(`  ${p}`);
        }
      });
      break;
    }
    case 'tool': {
      parts.forEach((p) => {
        term.writeln(`${CYAN}${p}${RST}`);
      });
      break;
    }
    case 'muho': {
      term.writeln('');
      parts.forEach((p, idx) => {
        if (idx === 0) {
          term.writeln(`${B_MAGENTA}┃${RST} ${MAGENTA}${p}${RST}  ${DIM}${line.time}${RST}`);
        } else {
          term.writeln(`${B_MAGENTA}┃${RST} ${p}`);
        }
      });
      break;
    }
    case 'warning': {
      term.writeln('');
      parts.forEach((p) => {
        term.writeln(`${B_YELLOW}┃${RST} ${YELLOW}${BOLD}${p}${RST}`);
      });
      break;
    }
    case 'stderr': {
      parts.forEach((p) => {
        term.writeln(`${RED}${p}${RST}`);
      });
      break;
    }
    case 'success': {
      parts.forEach((p) => {
        term.writeln(`${B_GREEN}${p}${RST}`);
      });
      break;
    }
    case 'cmd': {
      term.writeln('');
      parts.forEach((p) => {
        const cleaned = p.startsWith('$ ') ? p.slice(2) : p;
        term.writeln(`${GREEN}❯${RST} ${BOLD}${cleaned}${RST}  ${DIM}${line.time}${RST}`);
      });
      break;
    }
    case 'prompt': {
      parts.forEach((p) => {
        term.writeln(`${GREEN}${p}${RST}`);
      });
      break;
    }
    case 'stdout':
    default: {
      parts.forEach((p) => {
        term.writeln(`${p}`);
      });
      break;
    }
  }
}

function writeInteractivePrompt(term: Terminal, node: MuhoNode, readOnly?: boolean) {
  const cols = term.cols || 84;
  term.writeln('');
  term.writeln(rule(cols));
  if (node.reconcileState === 'machine_offline') {
    term.write(tr('{0}✖ machine_offline ({1}) — 等待 hc machine login{2}', RED, node.hc.machine, RST));
  } else if (node.status === 'disconnected' || node.reconcileState === 'stopped') {
    const hasSession = Boolean(node.agent?.sessionId && node.agent.sessionId !== 'pending');
    term.write(
      node.agent
        ? tr('{0}✖ 进程已退出 — 点击下方「{1}」或「切换 Harness / 配置」{2}', RED, hasSession ? tr('恢复会话') : tr('重新启动'), RST)
        : tr('{0}✖ 终端已退出 — 点击下方「重建 PTY」{1}', RED, RST),
    );
  } else if (node.agent === null && readOnly) {
    term.write(tr('{0}○ observe: true (只读观察) · 切换下方「输入」可直接键入命令{1}', DIM, RST));
  } else if (node.agent) {
    const model = node.agent.config?.model ?? node.agent.client;
    const effort = node.agent.config?.effort ?? 'high';
    term.write(
      `${DIM}auto · ${model} · ${effort}${RST}\r\n${B_BLUE}${BOLD}›${RST} `
    );
  } else {
    term.write(`${GREEN}${BOLD}❯${RST} `);
  }
}

export const XtermCanvas = forwardRef<XtermCanvasHandle, XtermCanvasProps>(({
  missionId,
  node,
  theme,
  visible = true,
  connected = false,
  disabled = false,
  readOnly = false,
  bannerSubtitle,
  liveWsUrl,
  onModeSync,
  onWsStatusChange,
  onPtyPresentationChange,
  onUserInteraction,
  onBlockedInput,
  onSubmitInput,
  onInterrupt,
  glossaryEnabled = true,
  glossaryTrigger = 'meta',
  glossaryContextLines = 8,
  onCaptureGlossaryTerm,
  onOpenPathInFiles,
}, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const kittyGfxRef = useRef<KittyGraphicsController | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [activeSelectionText, setActiveSelectionText] = useState<string>('');
  const [capturedToast, setCapturedToast] = useState<{
    label: string;
    tone: 'success' | 'error';
  } | null>(null);
  const [hoveredLink, setHoveredLink] = useState<{
    display: string;
    kind: 'url' | 'path';
    modifierHeld: boolean;
    direct: 'html' | 'files' | null;
    forward: boolean;
  } | null>(null);
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [reconnectingAttempt, setReconnectingAttempt] = useState<number>(0);
  const capturedToastTimerRef = useRef<number | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
  const lastSentCellRef = useRef<[number, number] | null>(null);
  /** Tracks the latest observe state acknowledged/sent on the live PTY WS to prevent demotion echo & double-takeover. */
  const serverObserveRef = useRef<boolean>(false);
  const observerGridRef = useRef<{ cols: number; rows: number } | null>(null);
  const syncViewportRef = useRef<(() => void) | null>(null);
  const kittyStateRef = useRef<{ depth: number; flags: number }>({ depth: 0, flags: 0 });
  const inputBufferRef = useRef<string>('');
  const documentLinksRef = useRef(new Map<string, string>());
  const linkLookupRef = useRef<AbortController | null>(null);
  const isCodex = node.agent?.client === 'codex' || node.runningApp === 'codex';
  const renderStateRef = useRef<{
    nodeId: string;
    lineCount: number;
    status: string;
    reconcileState: string;
    readOnly: boolean;
  }>({
    nodeId: '',
    lineCount: 0,
    status: '',
    reconcileState: '',
    readOnly: false,
  });

  // Latest callbacks & flags for onData listener
  const latestRef = useRef({
    isCodex,
    theme,
    disabled,
    readOnly,
    isTerminal: node.agent === null,
    agentClient: node.agent?.client ?? null,
    missionId: missionId ?? null,
    nodeId: node.id,
    workspace: node.workspace,
    machine: node.hc.machine || 'local',
    liveMode: Boolean(liveWsUrl),
    glossaryEnabled,
    glossaryTrigger,
    glossaryContextLines,
    onCaptureGlossaryTerm,
    onOpenPathInFiles,
    onModeSync,
    onWsStatusChange,
    onPtyPresentationChange,
    onUserInteraction,
    onBlockedInput,
    onSubmitInput,
    onInterrupt,
  });
  latestRef.current = {
    isCodex,
    theme,
    disabled,
    readOnly,
    isTerminal: node.agent === null,
    agentClient: node.agent?.client ?? null,
    missionId: missionId ?? null,
    nodeId: node.id,
    workspace: node.workspace,
    machine: node.hc.machine || 'local',
    liveMode: Boolean(liveWsUrl),
    glossaryEnabled,
    glossaryTrigger,
    glossaryContextLines,
    onCaptureGlossaryTerm,
    onOpenPathInFiles,
    onModeSync,
    onWsStatusChange,
    onPtyPresentationChange,
    onUserInteraction,
    onBlockedInput,
    onSubmitInput,
    onInterrupt,
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<AbortController | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [overTerminal, setOverTerminal] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  useLayoutEffect(() => {
    setDraggingFiles(false);
    setOverTerminal(false);
    setUploadProgress('');
    return () => {
      uploadRef.current?.abort();
      uploadRef.current = null;
    };
  }, [missionId, node.id, node.agent?.sessionId, node.agent?.client, node.hc.machine, node.hc.paneId, liveWsUrl, visible, disabled]);

  const pastingImageRef = useRef(false);
  const [pendingForwardPrompt, setPendingForwardPrompt] = useState<{
    rawUrl: string;
    targetPort: number;
    targetMachine: string;
    protocol: 'http:' | 'https:';
    pathSuffix: string;
    serverId: string;
    serverName: string;
    busy: boolean;
  } | null>(null);

  useEffect(() => {
    setPendingForwardPrompt(null);
  }, [missionId, node.id, node.hc.machine]);

  const codexPrefetchRef = useRef<{
    subscriber: ((links: Map<string, string>) => void) | null;
    hadWorkingSincePrefetch: boolean;
  }>({
    subscriber: null,
    hadWorkingSincePrefetch: false,
  });

  // Clear the cached title map only when the underlying Codex node/session binding changes.
  useEffect(() => {
    documentLinksRef.current.clear();
  }, [missionId, node.id, isCodex, node.agent?.sessionId, liveWsUrl]);

  // Codex can emit only the styled title. Coalesce initial/re-visible/session-change prefetches
  // per `(missionId, node.id, sessionId)` without aborting on unrelated `node.status` changes.
  useEffect(() => {
    if (!missionId || !liveWsUrl || !visible || !isCodex) {
      codexPrefetchRef.current.subscriber = null;
      return () => {
        linkLookupRef.current?.abort();
      };
    }
    const sessionId = node.agent?.sessionId ?? null;
    let active = true;
    const subscriber = (links: Map<string, string>) => {
      if (active) {
        documentLinksRef.current = links;
      }
    };
    codexPrefetchRef.current.hadWorkingSincePrefetch = false;
    codexPrefetchRef.current.subscriber = subscriber;
    const key = sharedCodexLinkPrefetch.request(missionId, node.id, sessionId, subscriber);
    return () => {
      active = false;
      linkLookupRef.current?.abort();
      sharedCodexLinkPrefetch.unsubscribe(key, subscriber);
      if (codexPrefetchRef.current.subscriber === subscriber) {
        codexPrefetchRef.current.subscriber = null;
      }
    };
  }, [missionId, node.id, isCodex, node.agent?.sessionId, liveWsUrl, visible]);

  // Refresh prefetched Codex links only at meaningful turn boundaries (`working` -> `idle`/`done`).
  useEffect(() => {
    if (!missionId || !liveWsUrl || !visible || !isCodex) return;
    if (node.status === 'working') {
      codexPrefetchRef.current.hadWorkingSincePrefetch = true;
      return;
    }
    const { subscriber, hadWorkingSincePrefetch } = codexPrefetchRef.current;
    if (!subscriber || !shouldTriggerCodexTurnPrefetch(hadWorkingSincePrefetch, node.status)) {
      return;
    }
    codexPrefetchRef.current.hadWorkingSincePrefetch = false;
    sharedCodexLinkPrefetch.request(
      missionId,
      node.id,
      node.agent?.sessionId ?? null,
      subscriber,
    );
  }, [missionId, node.id, isCodex, node.agent?.sessionId, node.status, liveWsUrl, visible]);
  const flashCapturedToast = (label: string, tone: 'success' | 'error' = 'success', duration?: number) => {
    setCapturedToast({ label, tone });
    if (capturedToastTimerRef.current !== null) {
      window.clearTimeout(capturedToastTimerRef.current);
    }
    capturedToastTimerRef.current = window.setTimeout(() => {
      capturedToastTimerRef.current = null;
      setCapturedToast(null);
    }, duration ?? (tone === 'error' ? 2800 : 1800));
  };

  const canAttach = Boolean(connected && visible && !disabled && liveWsUrl && missionId && node.agent && node.hc.paneId);
  const attachmentHost = node.hc.machine === 'local'
    ? getCachedDesktopBridge()?.activeServerName || getRuntimeServerDisplayName() || tr('目标机')
    : node.hc.machine;

  const remote = node.hc.machine !== 'local' || isRemoteServerContext();
  const offerDrop = canAttach && remote && !node.hasPendingRequest &&
    (node.status === 'idle' || node.status === 'done');

  const [showFileHint, hideFileHint] = useFirstHint(
    'first-remote',
    offerDrop && !draggingFiles && !uploadProgress && !hasSeenHint('attach'),
  );

  // Reveal the drop zone before the pointer reaches the terminal. OS drags may
  // end outside the WebView, so clear a stale highlight when dragover stops.
  useEffect(() => {
    if (!canAttach) return;
    let expiry: number;
    const reset = () => {
      window.clearTimeout(expiry);
      setDraggingFiles(false);
      setOverTerminal(false);
    };
    const reveal = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files') || uploadRef.current) return;
      setDraggingFiles(true);
      window.clearTimeout(expiry);
      expiry = window.setTimeout(reset, 700);
    };
    window.addEventListener('dragenter', reveal, true);
    window.addEventListener('dragover', reveal, true);
    window.addEventListener('drop', reset, true);
    window.addEventListener('dragend', reset);
    return () => {
      window.removeEventListener('dragenter', reveal, true);
      window.removeEventListener('dragover', reveal, true);
      window.removeEventListener('drop', reset, true);
      window.removeEventListener('dragend', reset);
      reset();
    };
  }, [canAttach]);

  const attachFiles = async (files: File[], source: 'picker' | 'drop') => {
    const ws = wsRef.current;
    const term = termRef.current;
    const { machine, paneId } = node.hc;
    if (!canAttach || !missionId || !paneId || !term || ws?.readyState !== WebSocket.OPEN) {
      flashCapturedToast(tr('请先连接 Agent 终端'), 'error');
      return;
    }
    if (uploadRef.current || !files.length) return;
    hideFileHint();
    if (files.some(file => file.size > 16 * 1024 * 1024)) {
      flashCapturedToast(tr('每个文件最多 16 MiB'), 'error');
      return;
    }

    const controller = new AbortController();
    uploadRef.current = controller;
    const paths: string[] = [];
    try {
      for (const file of files) {
        setUploadProgress(tr('正在上传到 {0}（{1}/{2}）', attachmentHost, paths.length + 1, files.length));
        const path = await daemonApi.uploadNodeAttachment(
          missionId, node.id, machine, paneId, file, controller.signal,
        );
        if (controller.signal.aborted) return;
        if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN || termRef.current !== term) {
          flashCapturedToast(tr('终端连接已变化，请重新添加文件'), 'error');
          return;
        }
        paths.push(/\s/.test(path) ? `"${path}"` : path);
      }
      term.paste(`${paths.join(' ')} `);
      term.focus();
      if (source === 'drop') rememberHint('attach');
      const offerPaste = remote && files.length === 1 && /^image\/(png|jpeg|gif|webp)$/.test(files[0]?.type ?? '');
      if (source === 'picker' && offerPaste && !hasSeenHint('screenshot')) {
        rememberHint('screenshot');
        flashCapturedToast(tr('图片路径已插入。下次截图后可直接按 {0} 粘贴。', isMacPlatform() ? '⌘V' : 'Ctrl+V'), 'success', 4800);
      } else if (!hasSeenHint('attach')) {
        rememberHint('attach');
        flashCapturedToast(tr('路径已插入。下次也可以直接拖入文件。'), 'success', 4200);
      } else {
        flashCapturedToast(tr('已插入 {0} 个文件的路径', paths.length));
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        flashCapturedToast(tr('添加文件失败：{0}', err instanceof Error ? err.message : String(err)), 'error');
      }
    } finally {
      if (uploadRef.current === controller) {
        uploadRef.current = null;
        setUploadProgress('');
      }
    }
  };

  const openTerminalLink = async (info: {
    kind: 'url' | 'path';
    target: string;
    fallbackTarget?: string;
  }) => {
    const { machine, workspace, missionId, nodeId, liveMode } = latestRef.current;
    const workspacePath = workspace.effectivePath ?? workspace.path;
    const displayTarget = formatLinkDisplay(info.target);
    const shortLabel =
      info.kind === 'path'
        ? displayTarget.split('/').filter(Boolean).pop() || displayTarget
        : displayTarget.replace(/^https?:\/\//i, '');
    const isHttpUrl = /^https?:\/\//i.test(info.target);
    const inTauri = isTauriDesktop();
    const isRemoteSrv = isRemoteServerContext();
    const bridge = getCachedDesktopBridge();

    // ADR-0010 D3 §3 & ADR-0014 D5: http(s):// URLs open locally, with automatic rewrite/forward prompt
    // when clicking a remote Server loopback URL (e.g. http://localhost:5173) from Desktop.
    if (isHttpUrl) {
      // ADR-0014 Phase 1 & 2: Intercept loopback URLs on remote Server (Layer 2) OR downstream Execution Machine (Layer 3)
      const needsPortForward = isRemoteSrv || machine !== 'local';
      if (inTauri && needsPortForward && hasDesktopCapability('port_forwarding')) {
        const loopback = parseLoopbackHttpUrl(info.target);
        if (loopback) {
          const activeServerId = bridge?.activeServerId ?? 'local';
          const activeServerName =
            bridge?.activeServerName || getRuntimeServerDisplayName() || activeServerId;
          const targetLabel = machine !== 'local' ? machine : activeServerName;
          let existingForward: { localPort: number } | undefined;
          try {
            const forwards = await invokeListPortForwards();
            existingForward = forwards.find(
              (f) =>
                f.serverId === activeServerId &&
                f.targetMachine === machine &&
                f.targetPort === loopback.port,
            );
          } catch {
            existingForward = undefined;
          }
          if (existingForward) {
            rememberHint('ports');
            const rewritten = buildLocalhostForwardUrl(
              existingForward.localPort,
              loopback.protocol,
              loopback.pathSuffix,
            );
            try {
              await invokeLocalOpenUrl(rewritten);
              flashCapturedToast(tr('已通过转发端口打开：localhost:{0}', existingForward.localPort));
            } catch {
              const copied = await copyTextToClipboard(rewritten);
              flashCapturedToast(
                copied
                  ? tr('已复制转发地址：localhost:{0}', existingForward.localPort)
                  : tr('无法打开转发地址：localhost:{0}', existingForward.localPort),
                copied ? 'success' : 'error',
              );
            }
            return;
          }
          setPendingForwardPrompt({
            rawUrl: info.target,
            targetPort: loopback.port,
            targetMachine: machine,
            protocol: loopback.protocol,
            pathSuffix: loopback.pathSuffix,
            serverId: activeServerId,
            serverName: targetLabel,
            busy: false,
          });
          return;
        }
      }
      if (inTauri) {
        try {
          await invokeLocalOpenUrl(info.target);
          flashCapturedToast(tr('已在本机打开链接：{0}', shortLabel));
          return;
        } catch {
          // Never fall through to remote Server's /api/ui/open when connected remotely
        }
      } else {
        const openedWin = window.open(info.target, '_blank', 'noopener,noreferrer');
        if (openedWin) {
          flashCapturedToast(tr('已打开链接：{0}', shortLabel));
          return;
        }
      }
      if (isRemoteSrv) {
        const copied = await copyTextToClipboard(info.target);
        flashCapturedToast(
          copied
            ? tr('已复制链接到本机剪贴板：{0}', shortLabel)
            : tr('无法在本机直接打开链接：{0}', shortLabel),
          copied ? 'success' : 'error',
        );
        return;
      }
    }

    const htmlPath = terminalHtmlPath(info.target);
    if (htmlPath && missionId && liveMode) {
      const match = resolveTerminalPathToMissionFile({
        rawTarget: htmlPath,
        missionId,
        node: { id: nodeId, workspace },
      });
      if (!match) {
        flashCapturedToast(tr('无法定位 HTML 文件'), 'error');
        return;
      }
      try {
        const notice = await openHtmlInBrowser(() => readTerminalHtml(missionId, match));
        flashCapturedToast(`${notice}：${shortLabel}`);
      } catch (err) {
        if (latestRef.current.missionId !== missionId || latestRef.current.nodeId !== nodeId) return;
        const opened = latestRef.current.onOpenPathInFiles?.(htmlPath, info.fallbackTarget);
        if (!opened) flashCapturedToast(err instanceof Error ? err.message : tr('打开 HTML 失败'), 'error');
      }
      return;
    }

    // ADR-0012: Prefer opening sandbox-contained file paths directly in the built-in read-only Files viewer
    const fileLink = info.kind === 'path' || /^file:\/\//i.test(info.target);
    if (fileLink && !isHttpUrl && latestRef.current.onOpenPathInFiles) {
      const openedInViewer = latestRef.current.onOpenPathInFiles(
        info.target,
        info.fallbackTarget,
      );
      if (openedInViewer) {
        flashCapturedToast(tr('已在文件查看器中打开：{0}', shortLabel));
        return;
      }
    }

    // File paths when connected to a remote Muho Server: never open Finder on the remote host; copy locally instead
    if (isRemoteSrv && info.kind === 'path') {
      const hostLabel =
        machine === 'local'
          ? bridge?.activeServerName || getRuntimeServerDisplayName() || tr('远端 Server')
          : machine;
      const copied = await copyTextToClipboard(displayTarget);
      flashCapturedToast(
        copied
          ? tr('远端路径 ({0}) 已复制：{1}', hostLabel, shortLabel)
          : tr('远端路径 ({0}) 无法直接在本机打开', hostLabel),
        copied ? 'success' : 'error',
      );
      return;
    }

    // Local Desktop file path: prefer Tauri native local path opener with full relative/wrapped parity
    if (inTauri && info.kind === 'path' && machine === 'local') {
      try {
        const res = await invokeLocalOpenPath({
          target: info.target,
          fallbackTarget: info.fallbackTarget,
          cwd: workspacePath,
        });
        const openedLabel = res.opened.split('/').filter(Boolean).pop() || res.opened;
        flashCapturedToast(tr('已打开：{0}', openedLabel));
        return;
      } catch {
        // Fall back to local daemon opener
      }
    }

    try {
      const res = await daemonApi.openExternalTarget({
        target: info.target,
        fallbackTarget: info.fallbackTarget,
        cwd: workspacePath,
        machine,
      });
      const openedLabel =
        res.kind === 'path'
          ? res.opened.split('/').filter(Boolean).pop() || res.opened
          : res.opened.replace(/^https?:\/\//i, '');
      flashCapturedToast(tr('已打开：{0}', openedLabel));
    } catch (err) {
      const typedErr = err as Error & { kind?: string };
      if (typedErr.kind === 'remote_path') {
        const copied = await copyTextToClipboard(displayTarget, { allowDaemonFallback: true });
        flashCapturedToast(
          copied
            ? tr('远端路径 ({0}) 已复制：{1}', machine, shortLabel)
            : tr('远端路径 ({0}) 无法直接本地打开', machine),
          copied ? 'success' : 'error',
        );
        return;
      }
      if (typedErr.kind === 'not_found') {
        flashCapturedToast(tr('路径不存在：{0}', shortLabel), 'error');
        return;
      }
      flashCapturedToast(tr('打开失败：{0}', typedErr.message || shortLabel), 'error');
    }
  };

  const captureCurrentSelection = (explainImmediately = false): boolean => {
    const term = termRef.current;
    const {
      glossaryEnabled: enabled,
      glossaryContextLines: ctxLines,
      onCaptureGlossaryTerm: onCapture,
      nodeId,
      agentClient,
      workspace,
    } = latestRef.current;
    if (!term || !enabled || !onCapture || !term.hasSelection()) return false;
    const rawSelected = term.getSelection().trim().replace(/\s+/g, ' ');
    if (!rawSelected || rawSelected.length > 240) return false;
    const contextSnippet = extractSelectionContext(term, ctxLines);
    onCapture({
      term: rawSelected,
      contextSnippet,
      sourceNodeId: nodeId,
      sourceClient: agentClient,
      sourceWorkspace: workspace.effectivePath ?? workspace.path,
      explainImmediately,
    });
    flashCapturedToast(explainImmediately ? tr('已发送解释：{0}', rawSelected) : tr('已加入术语清单：{0}', rawSelected));
    return true;
  };

  // Server mode updates are acknowledgements. Only explicit user actions change control.
  const takeControl = () => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !serverObserveRef.current) return;
    // The observer grid can be much narrower than the local window.
    const local = fitRef.current?.proposeDimensions();
    const term = termRef.current;
    const cols = local && local.cols >= 20 ? local.cols : term?.cols;
    const rows = local && local.rows >= 6 ? local.rows : term?.rows;
    serverObserveRef.current = false;
    ws.send(JSON.stringify({ type: 'takeover', cols, rows }));
    latestRef.current.onModeSync?.(false);
  };

  useImperativeHandle(
    ref,
    () => ({
      takeControl,
      chooseFiles: () => fileInputRef.current?.click(),
      sendRaw: (data: string) => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return false;
        takeControl();
        // Daemon serializes per-socket WS messages so `input` runs cleanly after `takeover` re-attach finishes
        ws.send(JSON.stringify({ type: 'input', data }));
        return true;
      },
      focus: (options) => {
        if (options?.scrollToBottom) termRef.current?.scrollToBottom();
        termRef.current?.focus();
      },
    }),
    []
  );

  // Mount xterm.js once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const isMac = isMacPlatform();
    let linkModifierHeld = false;
    let activeHoverLink: ActiveHoverLinkInfo | null = null;
    let lastMouseDownPos: { x: number; y: number } | null = null;
    let linkHighlightLayer: HTMLDivElement | null = null;

    const clearLinkUnderlines = () => {
      if (linkHighlightLayer && linkHighlightLayer.childElementCount > 0) {
        linkHighlightLayer.textContent = '';
      }
    };

    const renderLinkUnderlines = () => {
      if (!linkHighlightLayer) return;
      if (!linkModifierHeld || !el.offsetWidth) {
        clearLinkUnderlines();
        return;
      }
      const { width: cellW, height: cellH } = measureXtermCellCssSize(term);
      if (cellW <= 0 || cellH <= 0) {
        clearLinkUnderlines();
        return;
      }
      const viewportY = term.buffer.active.viewportY;
      const frag = document.createDocumentFragment();
      const segments: LinkLineSegment[] = [];
      const buffer = term.buffer.active;
      for (let y = viewportY + 1; y <= viewportY + term.rows; y++) {
        const links = documentLinksInRow(buffer, y, documentLinksRef.current);
        links.push(...computeLinksForBufferLine(buffer, y, term.cols));
        // A wrapped link is returned for each covered row.
        for (const link of links) {
          for (const part of link.segments) {
            if (part.y === y) segments.push(part);
          }
        }
      }
      if (activeHoverLink?.isOsc8) segments.push(...activeHoverLink.segments);
      for (const seg of segments) {
        const viewRow = seg.y - 1 - viewportY;
        if (viewRow < 0 || viewRow >= term.rows) continue;
        const colStart = Math.max(0, seg.xStart - 1);
        const colEnd = Math.min(term.cols - 1, seg.xEnd - 1);
        if (colEnd < colStart) continue;
        const bar = document.createElement('div');
        bar.className = 'muho-link-underline-seg';
        bar.style.left = `${(colStart * cellW).toFixed(2)}px`;
        bar.style.top = `${((viewRow + 1) * cellH - 2).toFixed(2)}px`;
        bar.style.width = `${((colEnd - colStart + 1) * cellW).toFixed(2)}px`;
        frag.appendChild(bar);
      }
      linkHighlightLayer.textContent = '';
      linkHighlightLayer.appendChild(frag);
    };

    type TerminalLink = Pick<ActiveHoverLinkInfo, 'kind' | 'target' | 'fallbackTarget' | 'isDocument'>;
    const directOpenTarget = (link: TerminalLink) => {
      const { missionId, liveMode, isCodex, onOpenPathInFiles } = latestRef.current;
      if (!missionId || !liveMode) return null;
      if (terminalHtmlPath(link.target)) return 'html';
      if (isCodex && onOpenPathInFiles && isCodexFileLink(link)) return 'files';
      return null;
    };

    const syncHoverDecorations = () => {
      renderLinkUnderlines();
      if (!activeHoverLink) return;
      const direct = directOpenTarget(activeHoverLink);
      if (activeHoverLink.link?.decorations) {
        activeHoverLink.link.decorations.underline = false;
        activeHoverLink.link.decorations.pointerCursor = Boolean(direct) || linkModifierHeld;
      }
      const forward = activeHoverLink.kind === 'url' && isTauriDesktop() &&
        hasDesktopCapability('port_forwarding') &&
        (isRemoteServerContext() || latestRef.current.machine !== 'local') &&
        Boolean(parseLoopbackHttpUrl(activeHoverLink.target));
      setHoveredLink({
        forward,
        display: activeHoverLink.display,
        kind: activeHoverLink.kind,
        modifierHeld: linkModifierHeld,
        direct,
      });
    };

    const clearHoveredLink = () => {
      activeHoverLink = null;
      renderLinkUnderlines();
      setHoveredLink(null);
    };

    const wasClickNotDrag = (ev: MouseEvent) => {
      if (!lastMouseDownPos) return true;
      return Math.hypot(ev.clientX - lastMouseDownPos.x, ev.clientY - lastMouseDownPos.y) < 4;
    };

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily:
        '"MesloLGS NF", "JetBrainsMono Nerd Font", "Hack Nerd Font", "FiraCode Nerd Font", "CaskaydiaCove Nerd Font", "Symbols Nerd Font Mono", "SF Mono", Menlo, Monaco, Consolas, ui-monospace, monospace',
      fontSize: 13.5,
      lineHeight: 1.45,
      letterSpacing: 0,
      scrollback: 5000,
      scrollSensitivity: 1,
      fastScrollSensitivity: 5,
      smoothScrollDuration: 0,
      macOptionIsMeta: true,
      macOptionClickForcesSelection: true,
      convertEol: true,
      theme: XTERM_THEMES[theme] ?? XTERM_THEMES.porcelain,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate(ev, uri) {
          if (!isAllowedOsc8Uri(uri)) return;
          if (!isLinkOpenModifier(ev, isMac)) return;
          if (!wasClickNotDrag(ev)) return;
          void openTerminalLink({
            kind: /^file:/i.test(uri) ? 'path' : 'url',
            target: uri,
          });
        },
        hover(ev, uri, range) {
          if (!isAllowedOsc8Uri(uri)) return;
          linkModifierHeld = isLinkOpenModifier(ev, isMac);
          activeHoverLink = {
            kind: /^file:/i.test(uri) ? 'path' : 'url',
            target: uri,
            display: formatLinkDisplay(uri),
            segments: [
              {
                y: range.start.y,
                xStart: range.start.x,
                xEnd: range.end.x,
              },
            ],
            isOsc8: true,
          };
          syncHoverDecorations();
        },
        leave(_ev, uri) {
          if (activeHoverLink?.target === uri) {
            clearHoveredLink();
          }
        },
      },
    });

    const fit = new FitAddon();
    const unicode11 = new Unicode11Addon();
    term.loadAddon(fit);
    term.loadAddon(unicode11);
    term.unicode.activeVersion = '11';
    term.open(el);

    const xtermScreenEl = term.element?.querySelector('.xterm-screen') as HTMLElement | null;
    if (xtermScreenEl) {
      const layer = document.createElement('div');
      layer.className = 'muho-link-highlight-layer';
      xtermScreenEl.appendChild(layer);
      linkHighlightLayer = layer;
    }

    installMultiLineOscLinkProvider(term, {
      isModifierHeld: () => linkModifierHeld,
      onActivate: (ev, info) => {
        if (!isLinkOpenModifier(ev, isMac)) return;
        if (!wasClickNotDrag(ev)) return;
        void openTerminalLink(info);
      },
      onHover: (ev, info) => {
        linkModifierHeld = isLinkOpenModifier(ev, isMac);
        activeHoverLink = info;
        syncHoverDecorations();
      },
      onLeave: (_ev, target) => {
        if (activeHoverLink?.target === target) {
          clearHoveredLink();
        }
      },
    });

    const terminalLinkProviderDisposable = term.registerLinkProvider(
      createTerminalLinkProvider({
        getBuffer: () => term.buffer.active,
        getDocumentLinks: () => documentLinksRef.current,
        getCols: () => term.cols,
        isModifierHeld: () => linkModifierHeld,
        onActivate: (ev, info) => {
          if (!isLinkOpenModifier(ev, isMac)) return;
          if (!wasClickNotDrag(ev)) return;
          void openTerminalLink(info);
        },
        onHover: (ev, info) => {
          linkModifierHeld = isLinkOpenModifier(ev, isMac);
          activeHoverLink = info;
          syncHoverDecorations();
        },
        onLeave: (_ev, target) => {
          if (activeHoverLink?.target === target) {
            clearHoveredLink();
          }
        },
      }),
    );

    let webgl: WebglAddon | null = null;
    const disposeWebgl = () => {
      webgl?.dispose();
      webgl = null;
    };
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(disposeWebgl);
      // addon-webgl 0.19 can sample stale glyphs after a shared atlas merge
      // (xterm.js #5883, #6042). The event fires inside rendering, so let the
      // frame finish before disposal restores xterm's DOM renderer and redraws.
      webgl.onRemoveTextureAtlasCanvas(() => queueMicrotask(disposeWebgl));
      term.loadAddon(webgl);
    } catch {
      webgl = null;
    }

    const sendLiveBytes = (seq: string): boolean => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      takeControl();
      ws.send(UTF8_ENCODER.encode(seq));
      return true;
    };

    // Kitty Graphics Protocol controller (inline thumbnails, e.g. Codex pasted images)
    const kittyGfx = new KittyGraphicsController({
      term,
      sendResponse: (seq) => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || serverObserveRef.current) return;
        ws.send(UTF8_ENCODER.encode(seq));
      },
      loadFile: (filePath) => daemonApi.fetchFsImageBlob(filePath, latestRef.current.machine),
      getCellMetrics: () => measureXtermCellCssSize(term),
      getDefaultBg: () => getXtermDisplayFacts(latestRef.current.theme).bg,
    });
    kittyGfxRef.current = kittyGfx;

    let imeComposing = false;
    const clearHelperTextarea = () => {
      if (!imeComposing && term.textarea && term.textarea.value.length > 0) {
        term.textarea.value = '';
      }
    };

    // Track Kitty keyboard protocol activation so Cmd+C can be forwarded as Super+C (`\x1b[99;9u`)
    // to TUIs like Codex that own mouse selection inside the terminal.
    const kittyPushDisposable = term.parser.registerCsiHandler(
      { prefix: '>', final: 'u' },
      (params) => {
        kittyStateRef.current.depth += 1;
        const flags = typeof params[0] === 'number' ? params[0] : 0;
        kittyStateRef.current.flags = flags;
        return false;
      },
    );
    const kittyPopDisposable = term.parser.registerCsiHandler(
      { prefix: '<', final: 'u' },
      (params) => {
        const count = typeof params[0] === 'number' && params[0] > 0 ? params[0] : 1;
        kittyStateRef.current.depth = Math.max(0, kittyStateRef.current.depth - count);
        if (kittyStateRef.current.depth === 0) kittyStateRef.current.flags = 0;
        return false;
      },
    );
    const kittySetDisposable = term.parser.registerCsiHandler(
      { prefix: '=', final: 'u' },
      (params) => {
        const flags = typeof params[0] === 'number' ? params[0] : 0;
        kittyStateRef.current.flags = flags;
        if (flags === 0) kittyStateRef.current.depth = 0;
        return false;
      },
    );

    let lastTuiCopySentTs = 0;
    const tryForwardTuiCopy = (): boolean => {
      const { disabled: isDis, liveMode } = latestRef.current;
      if (!liveMode || isDis || serverObserveRef.current) return false;
      const hasTuiCopySupport =
        term.modes.mouseTrackingMode !== 'none' ||
        kittyStateRef.current.depth > 0 ||
        kittyStateRef.current.flags > 0;
      if (!hasTuiCopySupport) return false;
      const now = performance.now();
      if (now - lastTuiCopySentTs < 80) return true;
      lastTuiCopySentTs = now;
      clearHelperTextarea();
      sendLiveBytes('\x1b[99;9u');
      return true;
    };

    // Handle OSC 52 clipboard writes (`\x1b]52;c;<base64>\x07`) from local & remote TUIs (AGY, Codex, tmux, vim)
    const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
      const semiIdx = data.indexOf(';');
      if (semiIdx === -1) return true;
      const payload = data.slice(semiIdx + 1);
      // Reject clipboard read queries (`?`) for security
      if (!payload || payload === '?') return true;
      const decoded = decodeBase64ToUtf8(payload);
      if (decoded !== null) {
        void copyTextToClipboard(decoded, {
          allowDaemonFallback: latestRef.current.liveMode,
          allowExecCommandFallback: false,
        }).then((ok) => {
          if (ok) {
            flashCapturedToast(tr('已复制 {0} 个字符', decoded.length));
          } else {
            flashCapturedToast(tr('复制失败：无法写入本机剪贴板'), 'error');
          }
        });
      }
      return true;
    });

    // Handle OSC 5522 Kitty Clipboard Protocol writes (`\x1b]5522;type=write...;<base64>\x1b\\`)
    // forwarded by hc-core for modern TUIs that split large multi-line copies across chunks.
    let osc5522Active = false;
    let osc5522Chunks: string[] = [];
    const osc5522Disposable = term.parser.registerOscHandler(5522, (data) => {
      const semiIdx = data.indexOf(';');
      const metaRaw = semiIdx === -1 ? data : data.slice(0, semiIdx);
      const payload = semiIdx === -1 ? '' : data.slice(semiIdx + 1);
      const params: Record<string, string> = {};
      for (const part of metaRaw.split(':')) {
        const eq = part.indexOf('=');
        if (eq > 0) {
          params[part.slice(0, eq)] = part.slice(eq + 1);
        }
      }
      const kind = params.type ?? '';
      if (kind === 'write') {
        osc5522Active = true;
        osc5522Chunks = [];
        return true;
      }
      if (kind === 'wdata' && osc5522Active) {
        const mime = params.mime ? decodeBase64ToUtf8(params.mime) ?? params.mime : 'text/plain';
        if (!mime || mime.startsWith('text/plain')) {
          if (payload) {
            osc5522Chunks.push(payload);
          } else if (osc5522Chunks.length > 0) {
            const joined = osc5522Chunks
              .map((chunk) => decodeBase64ToUtf8(chunk) ?? '')
              .join('');
            osc5522Active = false;
            osc5522Chunks = [];
            if (joined) {
              void copyTextToClipboard(joined, {
                allowDaemonFallback: latestRef.current.liveMode,
                allowExecCommandFallback: false,
              }).then((ok) => {
                if (ok) {
                  flashCapturedToast(tr('已复制 {0} 个字符', joined.length));
                } else {
                  flashCapturedToast(tr('复制失败：无法写入本机剪贴板'), 'error');
                }
              });
            }
          }
        }
      }
      return true;
    });

    // In the alternate buffer xterm turns wheel movement into keyboard arrows.
    // Keep scrollback usable locally, but never let scrolling acquire control.
    term.attachCustomWheelEventHandler(() =>
      !serverObserveRef.current || term.buffer.active.type !== 'alternate'
    );

    const copySelection = () => {
      const selected = term.getSelection();
      if (!selected) return;
      void copyTextToClipboard(selected, {
        allowDaemonFallback: latestRef.current.liveMode,
      }).then((ok) => {
        if (ok) {
          flashCapturedToast(tr('已复制到剪贴板'));
        } else {
          flashCapturedToast(tr('复制失败：无法写入本机剪贴板'), 'error');
        }
      });
    };

    // Native macOS terminal shortcuts (Cmd+C/V) + Shift+Enter multiline input for TUI harnesses
    // + Herdr-aligned macOS navigation/editing shortcuts (Cmd/Option + Arrow/Backspace/Delete).
    term.attachCustomKeyEventHandler((ev) => {
      // Never intercept keys while an IME composition candidate menu is active
      if (ev.isComposing || ev.keyCode === 229 || imeComposing) {
        return true;
      }

      const { disabled: isDis, liveMode, isTerminal, agentClient } = latestRef.current;

      // Shift+Enter: xterm.js ignores Shift on Enter and sends bare `\r` (submitting prompts).
      // Emit Kitty CSI u (`\x1b[13;2u`) for modern TUI harnesses (Codex/Claude/Agy/Pi/OpenCode),
      // and ESC+CR (`\x1b\r`) for Kimi (prompt_toolkit) & Pure Terminal shells (avoids literal `13;2u`).
      if (
        ev.key === 'Enter' &&
        ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.metaKey &&
        !ev.isComposing
      ) {
        if (liveMode && !isDis) {
          if (ev.type === 'keydown') {
            ev.preventDefault();
            const seq = isTerminal || agentClient === 'kimi' ? '\x1b\r' : '\x1b[13;2u';
            sendLiveBytes(seq);
          }
          return false;
        }
      }

      // Herdr.app-aligned macOS cursor movement & deletion shortcuts:
      // xterm.js drops Cmd+Arrow completely (without preventDefault, which moves the hidden
      // textarea's caret/selection and corrupts subsequent IME commits) and maps Option+Arrow
      // to CSI 1;3C/D instead of readline/Codex-universal ESC f / ESC b.
      if (liveMode && !isDis) {
        if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
          let seq: string | null = null;
          if (ev.key === 'ArrowLeft') seq = '\x01';
          else if (ev.key === 'ArrowRight') seq = '\x05';
          else if (ev.key === 'Backspace') seq = '\x15';
          if (seq !== null) {
            if (ev.type === 'keydown') {
              ev.preventDefault();
              clearHelperTextarea();
              sendLiveBytes(seq);
            }
            return false;
          }
        }

        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
          let seq: string | null = null;
          if (ev.key === 'ArrowLeft') seq = '\x1bb';
          else if (ev.key === 'ArrowRight') seq = '\x1bf';
          else if (ev.key === 'Backspace') seq = '\x17';
          else if (ev.key === 'Delete') seq = '\x1bd';
          if (seq !== null) {
            if (ev.type === 'keydown') {
              ev.preventDefault();
              clearHelperTextarea();
              sendLiveBytes(seq);
            }
            return false;
          }
        }

        // Prevent WKWebView from selecting stale text inside the hidden helper textarea on Cmd+Shift+Arrow
        if (
          ev.metaKey &&
          ev.shiftKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (ev.key === 'ArrowLeft' ||
            ev.key === 'ArrowRight' ||
            ev.key === 'ArrowUp' ||
            ev.key === 'ArrowDown')
        ) {
          if (ev.type === 'keydown') {
            ev.preventDefault();
            clearHelperTextarea();
          }
          return false;
        }
      }

      if (ev.type !== 'keydown') return true;

      // Keep hidden helper textarea clean across cursor movements so IME composition never splices stale text
      if (
        ev.key === 'ArrowLeft' ||
        ev.key === 'ArrowRight' ||
        ev.key === 'ArrowUp' ||
        ev.key === 'ArrowDown' ||
        ev.key === 'Home' ||
        ev.key === 'End'
      ) {
        clearHelperTextarea();
      }

      // Let workbench search & split-pane shortcuts bubble cleanly without sending escape bytes to the PTY.
      if ((ev.metaKey || (ev.ctrlKey && ev.shiftKey)) && ev.key.toLowerCase() === 'k') return false;
      if (isMacPlatform()) {
        if (
          ev.metaKey &&
          !ev.ctrlKey &&
          (ev.code === 'KeyD' ||
            ev.code === 'Backslash' ||
            (ev.altKey &&
              (ev.key === 'ArrowLeft' ||
                ev.key === 'ArrowRight' ||
                ev.key === 'ArrowUp' ||
                ev.key === 'ArrowDown' ||
                ev.code === 'Equal')) ||
            (!ev.altKey &&
              !ev.shiftKey &&
              (ev.code === 'BracketLeft' || ev.code === 'BracketRight')) ||
            (ev.shiftKey && !ev.altKey && (ev.key === 'Enter' || ev.code === 'KeyW')))
        ) {
          return false;
        }
        if (ev.metaKey && ev.shiftKey && !ev.ctrlKey && !ev.altKey && ev.code === 'KeyE' && !term.hasSelection()) {
          return false;
        }
      } else if (ev.ctrlKey && !ev.metaKey) {
        if (
          (ev.altKey &&
            (ev.code === 'Backslash' ||
              ev.code === 'Minus' ||
              ev.code === 'Equal' ||
              ev.code === 'BracketLeft' ||
              ev.code === 'BracketRight' ||
              ev.key === 'ArrowLeft' ||
              ev.key === 'ArrowRight' ||
              ev.key === 'ArrowUp' ||
              ev.key === 'ArrowDown')) ||
          (ev.shiftKey &&
            !ev.altKey &&
            (ev.key === 'Enter' || ev.code === 'KeyW' || ev.code === 'KeyE'))
        ) {
          return false;
        }
      }

      if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'v') {
        const {
          liveMode: isLive,
          missionId: mId,
          machine: targetMachine,
          disabled: isDis,
        } = latestRef.current;
        const needsCrossMachineImagePaste = isRemoteServerContext() || targetMachine !== 'local';
        if (isLive && mId && !isDis && needsCrossMachineImagePaste) {
          ev.preventDefault();
          void handleCrossMachineCtrlV();
          return false;
        }
      }

      if (ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        const key = ev.key.toLowerCase();
        if (key === 'e' && term.hasSelection() && latestRef.current.glossaryEnabled && latestRef.current.onCaptureGlossaryTerm) {
          ev.preventDefault();
          captureCurrentSelection(ev.shiftKey);
          return false;
        }
        if (key === 'c' && !ev.shiftKey) {
          if (term.hasSelection()) {
            ev.preventDefault();
            copySelection();
            return false;
          }
          // No xterm selection: if the running TUI (e.g. Codex) owns mouse selection or Kitty keyboard protocol,
          // forward Super+C (`\x1b[99;9u`) so it copies its internal highlighted selection (via host clipboard / OSC 52).
          if (tryForwardTuiCopy()) {
            ev.preventDefault();
            return false;
          }
        }
        if (key === 'v') {
          return false;
        }
      }
      return true;
    });

    let viewportScale = 1;
    const syncFitAndResize = () => {
      const grid = observerGridRef.current;
      if (latestRef.current.liveMode && serverObserveRef.current) {
        // Keep the controller's exact character grid, including while this tab is hidden.
        // Fitting to the observer would wrap lines before the TUI's cursor coordinates.
        if (!grid || !term.element) return;
        if (term.cols !== grid.cols || term.rows !== grid.rows) {
          term.resize(grid.cols, grid.rows);
        }
        if (!el.clientWidth || !el.clientHeight) return;
        const local = fit.proposeDimensions();
        if (!local) return;
        viewportScale = Math.min(1, local.cols / grid.cols, local.rows / grid.rows);
        const style = term.element.style;
        style.transformOrigin = 'top left';
        style.transform = viewportScale < 1 ? `scale(${viewportScale})` : '';
        style.width = viewportScale < 1 ? `${100 / viewportScale}%` : '';
        style.height = viewportScale < 1 ? `${100 / viewportScale}%` : '';
        return;
      }
      if (term.element && term.element.style.transform) {
        viewportScale = 1;
        term.element.style.transform = '';
        term.element.style.width = '';
        term.element.style.height = '';
      }
      if (el.offsetWidth < 160 || el.offsetHeight < 80) return;
      try {
        const proposed = fit.proposeDimensions();
        if (!proposed || proposed.cols < 20 || proposed.rows < 6) return;
        fit.fit();
        const ws = wsRef.current;
        if (
          latestRef.current.liveMode &&
          !serverObserveRef.current &&
          ws &&
          ws.readyState === WebSocket.OPEN &&
          term.cols >= 20 &&
          term.rows >= 6 &&
          (term.cols !== lastSentSizeRef.current.cols || term.rows !== lastSentSizeRef.current.rows)
        ) {
          lastSentSizeRef.current = { cols: term.cols, rows: term.rows };
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
        const cell = measureXtermCellDeviceSize(term);
        if (
          cell &&
          latestRef.current.liveMode &&
          !serverObserveRef.current &&
          ws &&
          ws.readyState === WebSocket.OPEN &&
          (!lastSentCellRef.current ||
            lastSentCellRef.current[0] !== cell[0] ||
            lastSentCellRef.current[1] !== cell[1])
        ) {
          lastSentCellRef.current = cell;
          const facts = getXtermDisplayFacts(latestRef.current.theme);
          ws.send(JSON.stringify({ type: 'facts', ...facts, cell }));
        }
        kittyGfx.scheduleRender();
        renderLinkUnderlines();
      } catch {
        // ignore if disposed
      }
    };

    syncViewportRef.current = syncFitAndResize;
    syncFitAndResize();
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(syncFitAndResize);
    }

    // Report real focus/blur events to hc-core for TUI apps (vim, Codex, Claude Code, tmux)
    const onTextareaFocus = () => {
      const ws = wsRef.current;
      if (latestRef.current.liveMode && !serverObserveRef.current && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'focus', focused: true }));
      }
    };
    const onTextareaBlur = () => {
      const ws = wsRef.current;
      if (latestRef.current.liveMode && !serverObserveRef.current && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'focus', focused: false }));
      }
    };

    // macOS WKWebView (Tauri) + Chinese IME fallback for shifted punctuation (`：`, `！`, `？`, `（`, `）`, `“`, `《`, etc.):
    // In @xterm/xterm 6.0.0, holding Shift keeps `_keyDownSeen = true`, causing `_inputEvent` to drop
    // direct-commit `insertText` events (`!e.composed || !this._keyDownSeen`), while CompositionHelper's
    // `setTimeout(0)` textarea diff can miss WKWebView's commit or never run when keyCode != 229.
    // Observe `term.onData` and only forward a committed `insertText` / `insertFromComposition` /
    // `compositionend` payload if xterm.js did not already emit it within 25ms.
    const xtermEmitted: Array<{ data: string; ts: number; consumed: boolean }> = [];
    const recordXtermEmitted = (data: string) => {
      xtermEmitted.push({ data, ts: performance.now(), consumed: false });
      if (xtermEmitted.length > 32) xtermEmitted.shift();
    };
    const consumeXtermEmitted = (text: string, sinceTs: number) => {
      for (let i = xtermEmitted.length - 1; i >= 0; i -= 1) {
        const entry = xtermEmitted[i];
        if (!entry || entry.ts < sinceTs) break;
        if (!entry.consumed && (entry.data === text || entry.data.includes(text))) {
          entry.consumed = true;
          return true;
        }
      }
      return false;
    };

    let lastBeforeInput: { data: string; ts: number } | null = null;
    let lastScheduled: { text: string; ts: number } | null = null;
    const pendingImeTimers = new Set<number>();
    let textareaClearTimer: number | null = null;

    const scheduleImeFallback = (text: string) => {
      if (!text) return;
      const { disabled: isDis, liveMode } = latestRef.current;
      if (!liveMode || isDis) return;
      const triggeredAt = performance.now();
      // Deduplicate duplicate DOM events (`compositionend` + `input`) from the same keystroke
      if (lastScheduled && lastScheduled.text === text && triggeredAt - lastScheduled.ts < 8) {
        return;
      }
      if (consumeXtermEmitted(text, triggeredAt - 15)) return;
      lastScheduled = { text, ts: triggeredAt };
      const timerId = window.setTimeout(() => {
        pendingImeTimers.delete(timerId);
        if (consumeXtermEmitted(text, triggeredAt - 15)) return;
        sendLiveBytes(text);
      }, 25);
      pendingImeTimers.add(timerId);
    };

    const onTextareaCompStart = () => {
      imeComposing = true;
      if (textareaClearTimer !== null) {
        window.clearTimeout(textareaClearTimer);
        textareaClearTimer = null;
      }
    };
    const onTextareaCompEnd = (ev: CompositionEvent) => {
      imeComposing = false;
      if (ev.data) {
        scheduleImeFallback(ev.data);
      }
      // Clear xterm's hidden helper textarea after CompositionHelper & fallback timers finish
      // so stale Chinese history never accumulates or desyncs caret position when navigating backward.
      if (textareaClearTimer !== null) {
        window.clearTimeout(textareaClearTimer);
      }
      textareaClearTimer = window.setTimeout(() => {
        textareaClearTimer = null;
        clearHelperTextarea();
      }, 45);
    };
    const isDirectCommitInputType = (inputType: string) =>
      inputType === 'insertText' || inputType === 'insertFromComposition';
    const onTextareaBeforeInput = (ev: Event) => {
      const ie = ev as InputEvent;
      if (isDirectCommitInputType(ie.inputType) && typeof ie.data === 'string' && ie.data.length > 0) {
        lastBeforeInput = { data: ie.data, ts: performance.now() };
      }
    };
    const onTextareaInput = (ev: Event) => {
      const ie = ev as InputEvent;
      if (!isDirectCommitInputType(ie.inputType)) return;
      if (ie.isComposing || imeComposing) return;
      const directData = typeof ie.data === 'string' && ie.data.length > 0 ? ie.data : '';
      const fallbackData =
        !directData && lastBeforeInput && performance.now() - lastBeforeInput.ts < 30
          ? lastBeforeInput.data
          : '';
      const text = directData || fallbackData;
      if (text) {
        lastBeforeInput = null;
        scheduleImeFallback(text);
      }
      if (textareaClearTimer !== null) {
        window.clearTimeout(textareaClearTimer);
      }
      textareaClearTimer = window.setTimeout(() => {
        textareaClearTimer = null;
        clearHelperTextarea();
      }, 45);
    };

    term.textarea?.addEventListener('focus', onTextareaFocus);
    term.textarea?.addEventListener('blur', onTextareaBlur);
    term.textarea?.addEventListener('compositionstart', onTextareaCompStart);
    term.textarea?.addEventListener('compositionend', onTextareaCompEnd);
    term.textarea?.addEventListener('beforeinput', onTextareaBeforeInput);
    term.textarea?.addEventListener('input', onTextareaInput);

    termRef.current = term;
    fitRef.current = fit;

    // Track active terminal selection for the non-focus-stealing Glossary pill
    const selectionDisposable = term.onSelectionChange(() => {
      if (!latestRef.current.glossaryEnabled || !latestRef.current.onCaptureGlossaryTerm) {
        setActiveSelectionText('');
        return;
      }
      const sel = term.hasSelection() ? term.getSelection().trim().replace(/\s+/g, ' ') : '';
      setActiveSelectionText(sel.length > 0 && sel.length <= 240 ? sel : '');
    });
    const renderDisposable = term.onRender(() => {
      if (linkModifierHeld) renderLinkUnderlines();
    });

    let press: {
      down: MouseEvent;
      deferred: boolean;
      link?: TerminalLink;
      unresolvedTitle?: string;
    } | null = null;

    // xterm measures cells before the observer viewport's CSS transform.
    const selectionCoords = (ev: MouseEvent) => {
      const { clientX, clientY } = ev;
      if (viewportScale === 1 || !xtermScreenEl) return { clientX, clientY };
      const { left, top } = xtermScreenEl.getBoundingClientRect();
      return {
        clientX: left + (clientX - left) / viewportScale,
        clientY: top + (clientY - top) / viewportScale,
      };
    };
    const isGlossaryGesture = (ev: MouseEvent) => {
      const { glossaryEnabled, glossaryTrigger, onCaptureGlossaryTerm } = latestRef.current;
      return glossaryEnabled && onCaptureGlossaryTerm && matchesGlossaryModifier(ev, glossaryTrigger);
    };

    // A mouse-reporting TUI takes the press before xterm can select. Delay that
    // press until we know whether to report a click or start a local selection.
    const replayMouseDown = (down: MouseEvent, selecting: boolean) => {
      // xterm forces local selection with Option on macOS and Shift elsewhere.
      const force = selecting && term.modes.mouseTrackingMode !== 'none';
      term.element?.dispatchEvent(new MouseEvent('mousedown', {
        ...selectionCoords(down),
        buttons: down.buttons,
        detail: down.detail,
        altKey: selecting ? force && isMac : down.altKey,
        shiftKey: selecting ? force && !isMac : down.shiftKey,
        ctrlKey: down.ctrlKey,
        metaKey: down.metaKey,
        cancelable: true,
      }));
    };
    const onSelectionMove = (ev: MouseEvent) => {
      if (!press || !(ev.buttons & 1) || ev.target === document) return;
      if (press.deferred) {
        if (wasClickNotDrag(ev)) return;
        press.deferred = false;
        press.link = undefined;
        press.unresolvedTitle = undefined;
        // Capture runs before xterm's document listener, so even a single move
        // selects text. xterm handles wide cells, soft wraps and edge scrolling.
        replayMouseDown(press.down, true);
      }
      if (viewportScale === 1) {
        window.removeEventListener('mousemove', onSelectionMove, true);
        return;
      }
      ev.stopPropagation();
      document.dispatchEvent(new MouseEvent('mousemove', {
        ...selectionCoords(ev),
        buttons: ev.buttons,
      }));
    };
    const onMouseDownCapture = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      linkLookupRef.current?.abort();
      lastMouseDownPos = { x: ev.clientX, y: ev.clientY };
      linkModifierHeld = isLinkOpenModifier(ev, isMac);
      const plainClick = !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey;
      const checkLink = (plainClick || linkModifierHeld) && latestRef.current.liveMode &&
        latestRef.current.missionId;
      const rect = xtermScreenEl?.getBoundingClientRect();
      let clicked: TerminalLink | undefined = activeHoverLink ?? undefined;
      let unresolvedTitle: string | undefined;
      if (checkLink && rect?.width && rect.height) {
        const x = Math.floor((ev.clientX - rect.left) * term.cols / rect.width) + 1;
        const y = Math.floor((ev.clientY - rect.top) * term.rows / rect.height) + 1 +
          term.buffer.active.viewportY;
        clicked = terminalLinkAtCell(term, x, y, documentLinksRef.current);
        const { isCodex, onOpenPathInFiles } = latestRef.current;
        if (isCodex && onOpenPathInFiles && clicked?.kind !== 'url' &&
            !/^file:/i.test(clicked?.target ?? '')) {
          const title = documentTitleAtCell(term.buffer.active, x, y);
          const visiblePath = clicked?.target === title && title && /[\\/]/.test(title);
          if (title && !visiblePath && !documentLinksRef.current.has(title)) unresolvedTitle = title;
        }
      }
      const tracking = term.modes.mouseTrackingMode !== 'none';
      const interceptLink = (linkModifierHeld && tracking) ||
        (checkLink && clicked && directOpenTarget(clicked));
      const link = interceptLink ? clicked : undefined;
      if (!link && !unresolvedTitle && !plainClick && !isGlossaryGesture(ev)) return;
      const deferred = tracking || !!link || !!unresolvedTitle || viewportScale !== 1;
      press = { down: ev, deferred, link, unresolvedTitle };
      if (press.deferred) {
        ev.preventDefault();
        ev.stopPropagation();
        term.focus();
        window.addEventListener('mousemove', onSelectionMove, true);
      }
    };
    // A click can arrive before the turn is mirrored or after its links have
    // fallen out of the 40-turn cache. Resolve the captured title on release,
    // before the TUI receives either half of the click.
    const openCodexTitle = async (title: string, literal?: TerminalLink) => {
      const { missionId, nodeId } = latestRef.current;
      if (!missionId) return;
      const ctrl = new AbortController();
      linkLookupRef.current = ctrl;
      try {
        const links = await fetchCodexLinks(missionId, nodeId, 200, ctrl.signal);
        if (ctrl.signal.aborted) return;
        documentLinksRef.current = links;
        const target = links.get(title);
        if (target) {
          void openTerminalLink({ kind: 'path', target });
          return;
        }
      } catch {
        if (ctrl.signal.aborted) return;
      }
      if (literal?.target === title) {
        void openTerminalLink(literal);
      } else {
        flashCapturedToast(tr('未找到对应的文件链接，请稍后重试'), 'error');
      }
    };
    const onWindowMouseUp = (ev: MouseEvent) => {
      if (ev.button !== 0 || !press) return;
      window.removeEventListener('mousemove', onSelectionMove, true);
      const { down, deferred, link, unresolvedTitle } = press;
      press = null;
      if (wasClickNotDrag(ev)) {
        if (link || unresolvedTitle) {
          ev.preventDefault();
          ev.stopPropagation();
          if (unresolvedTitle) void openCodexTitle(unresolvedTitle, link);
          else if (link) void openTerminalLink(link);
        } else if (deferred) {
          // xterm will pair this press with the real mouseup at document level.
          replayMouseDown(down, false);
        }
        return;
      }
      if (deferred) return;
      if (isGlossaryGesture(down) || isGlossaryGesture(ev)) {
        if (captureCurrentSelection(false)) term.clearSelection();
        return;
      }
      copySelection();
    };
    const onModifierKeyChange = (ev: KeyboardEvent) => {
      const nextHeld = isLinkOpenModifier(ev, isMac);
      if (nextHeld !== linkModifierHeld) {
        linkModifierHeld = nextHeld;
        syncHoverDecorations();
      }
    };
    const onWindowBlur = () => {
      window.removeEventListener('mousemove', onSelectionMove, true);
      if (press && !press.deferred) term.clearSelection();
      press = null;
      if (linkModifierHeld) {
        linkModifierHeld = false;
        syncHoverDecorations();
      }
    };
    xtermScreenEl?.addEventListener('mousedown', onMouseDownCapture, true);
    el.addEventListener('mouseleave', clearHoveredLink);
    window.addEventListener('mouseup', onWindowMouseUp, true);
    window.addEventListener('keydown', onModifierKeyChange);
    window.addEventListener('keyup', onModifierKeyChange);
    window.addEventListener('blur', onWindowBlur);

    const injectPastedImagePathToPty = (targetPath: string): boolean => {
      if (term.modes.bracketedPasteMode) {
        return sendLiveBytes(`\x1b[200~${targetPath}\x1b[201~`);
      }
      const quoted = /\s/.test(targetPath)
        ? `'${targetPath.replace(/'/g, `'"'"'`)}'`
        : targetPath;
      return sendLiveBytes(`${quoted} `);
    };

    const uploadAndInjectPastedImage = async (
      payload: Blob | { dataBase64: string },
    ): Promise<boolean> => {
      const { liveMode: isLive, missionId: mId, nodeId: nId, machine: targetMachine } =
        latestRef.current;
      if (!isLive || !mId || !nId) return false;
      if (pastingImageRef.current) return true;
      pastingImageRef.current = true;
      const hostLabel =
        targetMachine !== 'local'
          ? targetMachine
          : getCachedDesktopBridge()?.activeServerName ||
            getRuntimeServerDisplayName() ||
            tr('目标机');
      flashCapturedToast(tr('正在上传截图至 {0}…', hostLabel));
      try {
        const saved = await daemonApi.uploadNodePasteImage(mId, nId, payload);
        // P1-4: Verify target node & live WS are still valid before injecting into PTY
        if (
          !latestRef.current.liveMode ||
          latestRef.current.disabled ||
          latestRef.current.missionId !== mId ||
          latestRef.current.nodeId !== nId
        ) {
          flashCapturedToast(tr('截图已上传但当前终端已切换：{0}', saved.path), 'error');
          return true;
        }
        const injected = injectPastedImagePathToPty(saved.path);
        const fileName = saved.path.split('/').pop() || saved.path;
        if (injected) {
          rememberHint('screenshot');
          flashCapturedToast(tr('已粘贴截图至 {0}：{1}', hostLabel, fileName));
        } else {
          flashCapturedToast(tr('截图已上传但终端连接已断开：{0}', saved.path), 'error');
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        flashCapturedToast(tr('截图粘贴失败：{0}', msg), 'error');
        return true;
      } finally {
        pastingImageRef.current = false;
      }
    };

    const readBrowserClipboardImage = async (): Promise<Blob | null> => {
      if (typeof navigator === 'undefined' || typeof navigator.clipboard?.read !== 'function') {
        return null;
      }
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            return await item.getType(imgType);
          }
        }
      } catch {
        // Permission denied or unsupported in current context
      }
      return null;
    };

    const handleCrossMachineCtrlV = async () => {
      let nativeUnsupported = false;
      // 1) Try native Desktop clipboard image first (macOS NSPasteboard / Linux wl-paste/xclip)
      if (isTauriDesktop()) {
        const nativeRes = await invokeLocalClipboardReadImage();
        if (nativeRes.kind === 'image') {
          await uploadAndInjectPastedImage({ dataBase64: nativeRes.payload.dataBase64 });
          return;
        }
        if (nativeRes.kind === 'error') {
          flashCapturedToast(tr('截图粘贴失败：{0}', nativeRes.message), 'error');
          return;
        }
        if (nativeRes.kind === 'unsupported') {
          nativeUnsupported = true;
        }
      }
      // 2) Try browser Async Clipboard API image read (also serves as fallback when client Desktop is older)
      const webImg = await readBrowserClipboardImage();
      if (webImg) {
        await uploadAndInjectPastedImage(webImg);
        return;
      }
      // 3) If client Desktop lacks `read_local_clipboard_image` IPC, warn cleanly when clipboard does not hold plain text
      if (nativeUnsupported) {
        let hasPlainText = false;
        if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') {
          try {
            hasPlainText = (await navigator.clipboard.readText()).length > 0;
          } catch {
            // Clipboard text read unavailable; fall back to hint
          }
        }
        if (!hasPlainText) {
          flashCapturedToast(
            tr('本机 Muho 桌面端版本较旧，暂不支持读取系统截图（请更新本机桌面端，或使用 Cmd+V 粘贴）'),
            'error',
          );
          return;
        }
      }
      // 4) No image in local clipboard: forward raw Ctrl+V (0x16) transparently (e.g. vim visual block)
      sendLiveBytes('\x16');
    };

    // Intercept DOM paste (Cmd+V / Edit -> Paste) when clipboard contains an image screenshot
    const onContainerPaste = (ev: ClipboardEvent) => {
      const { liveMode: isLive, missionId: mId, disabled: isDis } = latestRef.current;
      if (!isLive || !mId || isDis || !ev.clipboardData) return;
      let imageFile: File | null = null;
      const items = ev.clipboardData.items;
      if (items) {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (item && item.kind === 'file' && item.type.startsWith('image/')) {
            const f = item.getAsFile();
            if (f && f.size > 0) {
              imageFile = f;
              break;
            }
          }
        }
      }
      if (!imageFile && ev.clipboardData.files && ev.clipboardData.files.length > 0) {
        for (let i = 0; i < ev.clipboardData.files.length; i += 1) {
          const f = ev.clipboardData.files[i];
          if (f && f.type.startsWith('image/') && f.size > 0) {
            imageFile = f;
            break;
          }
        }
      }
      if (!imageFile) {
        const plainText = ev.clipboardData.getData('text/plain');
        if (!plainText) {
          // macOS WKWebView may omit TIFF screenshots from DOM clipboardData; fall back to native NSPasteboard or Async Clipboard API
          void (async () => {
            let nativeUnsupported = false;
            if (isTauriDesktop()) {
              const nativeRes = await invokeLocalClipboardReadImage();
              if (nativeRes.kind === 'image') {
                await uploadAndInjectPastedImage({ dataBase64: nativeRes.payload.dataBase64 });
                return;
              }
              if (nativeRes.kind === 'error') {
                flashCapturedToast(tr('截图粘贴失败：{0}', nativeRes.message), 'error');
                return;
              }
              if (nativeRes.kind === 'unsupported') {
                nativeUnsupported = true;
              }
            }
            const webImg = await readBrowserClipboardImage();
            if (webImg) {
              await uploadAndInjectPastedImage(webImg);
              return;
            }
            if (nativeUnsupported) {
              flashCapturedToast(
                tr('本机 Muho 桌面端版本较旧，无法读取系统剪贴板截图，请更新本机桌面端后重试'),
                'error',
              );
            }
          })();
        }
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      void uploadAndInjectPastedImage(imageFile);
    };
    el.addEventListener('paste', onContainerPaste, true);

    // macOS Tauri WKWebView Edit -> Copy menu (Cmd+C) may dispatch a DOM `copy` event directly
    // without firing `keydown`. Handle both xterm selections and TUI-owned selections cleanly here.
    const onContainerCopy = (ev: ClipboardEvent) => {
      if (term.hasSelection()) {
        const selected = term.getSelection();
        if (selected) {
          ev.preventDefault();
          const inDesktop = isTauriDesktop();
          if (!inDesktop) {
            ev.clipboardData?.setData('text/plain', selected);
          }
          void copyTextToClipboard(selected, {
            allowDaemonFallback: latestRef.current.liveMode,
            allowExecCommandFallback: false,
          }).then((ok) => {
            if (ok || (!inDesktop && Boolean(ev.clipboardData))) {
              flashCapturedToast(tr('已复制到剪贴板'));
            } else {
              flashCapturedToast(tr('复制失败：无法写入本机剪贴板'), 'error');
            }
          });
        }
        return;
      }
      const domSelection = window.getSelection()?.toString() ?? '';
      if (!domSelection && tryForwardTuiCopy()) {
        ev.preventDefault();
      }
    };
    el.addEventListener('copy', onContainerCopy, true);

    // xterm emits focus reports and terminal query replies through onData too. Replaying
    // history on two observers must never start a takeover -> reattach -> replay loop.
    // xterm 6 fires onUserInput synchronously just before onData for keys, paste and IME.
    const core = (term as unknown as {
      _core?: { coreService?: { onUserInput?: (fn: () => void) => { dispose(): void } } };
    })._core;
    let userInput = false;
    const markUserInput = () => { userInput = true; };
    const inputSource = core?.coreService?.onUserInput?.(markUserInput) ?? term.onKey(markUserInput);
    const dataDisposable = term.onData((data) => {
      const fromUser = userInput;
      userInput = false;
      if (fromUser && !data.startsWith('\x1b[<')) {
        latestRef.current.onUserInteraction?.();
      }
      if (serverObserveRef.current && latestRef.current.liveMode) {
        // xterm also flags SGR mouse motion, clicks and wheel reports as user input.
        if (!fromUser || data.startsWith('\x1b[<')) return;
      }
      recordXtermEmitted(data);
      const {
        disabled: isDis,
        readOnly: isRo,
        isTerminal,
        liveMode,
        onSubmitInput: submit,
        onInterrupt: intr,
      } = latestRef.current;
      if (isDis) return;

      // Real live PTY mode: send raw binary UTF-8 bytes directly over WebSocket (zero JSON overhead)
      if (liveMode) {
        sendLiveBytes(data);
        return;
      }

      if (isTerminal && isRo) return;

      // Ctrl+C
      if (data === '\x03') {
        if (inputBufferRef.current.length > 0) {
          term.write('^C\r\n');
          inputBufferRef.current = '';
          term.write(isTerminal ? `${GREEN}${BOLD}❯${RST} ` : `${B_BLUE}${BOLD}›${RST} `);
        } else if (isTerminal && intr) {
          intr();
        }
        return;
      }

      // Enter
      if (data === '\r') {
        const text = inputBufferRef.current.trim();
        inputBufferRef.current = '';
        if (text) {
          submit(text);
        }
        return;
      }

      // Backspace
      if (data === '\x7f') {
        if (inputBufferRef.current.length > 0) {
          const chars = Array.from(inputBufferRef.current);
          const removed = chars.pop() ?? '';
          inputBufferRef.current = chars.join('');
          // Wide CJK chars occupy 2 cells
          const isWide = /[^\u0000-\u00ff]/.test(removed);
          term.write(isWide ? '\b \b\b \b' : '\b \b');
        }
        return;
      }

      // Ignore escape sequences / control chars
      if (data.startsWith('\x1b') || data.charCodeAt(0) < 32) {
        return;
      }

      inputBufferRef.current += data;
      term.write(data);
    });

    let rafId = 0;
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncFitAndResize);
    });
    resizeObserver.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      if (capturedToastTimerRef.current !== null) {
        window.clearTimeout(capturedToastTimerRef.current);
        capturedToastTimerRef.current = null;
      }
      for (const timerId of pendingImeTimers) {
        window.clearTimeout(timerId);
      }
      pendingImeTimers.clear();
      if (textareaClearTimer !== null) {
        window.clearTimeout(textareaClearTimer);
        textareaClearTimer = null;
      }
      syncViewportRef.current = null;
      resizeObserver.disconnect();
      xtermScreenEl?.removeEventListener('mousedown', onMouseDownCapture, true);
      el.removeEventListener('mouseleave', clearHoveredLink);
      window.removeEventListener('mousemove', onSelectionMove, true);
      window.removeEventListener('mouseup', onWindowMouseUp, true);
      window.removeEventListener('keydown', onModifierKeyChange);
      window.removeEventListener('keyup', onModifierKeyChange);
      window.removeEventListener('blur', onWindowBlur);
      el.removeEventListener('paste', onContainerPaste, true);
      el.removeEventListener('copy', onContainerCopy, true);
      terminalLinkProviderDisposable.dispose();
      renderDisposable.dispose();
      selectionDisposable.dispose();
      linkHighlightLayer?.remove();
      linkHighlightLayer = null;
      osc52Disposable.dispose();
      osc5522Disposable.dispose();
      kittyPushDisposable.dispose();
      kittyPopDisposable.dispose();
      kittySetDisposable.dispose();
      term.textarea?.removeEventListener('focus', onTextareaFocus);
      term.textarea?.removeEventListener('blur', onTextareaBlur);
      term.textarea?.removeEventListener('compositionstart', onTextareaCompStart);
      term.textarea?.removeEventListener('compositionend', onTextareaCompEnd);
      term.textarea?.removeEventListener('beforeinput', onTextareaBeforeInput);
      term.textarea?.removeEventListener('input', onTextareaInput);
      inputSource.dispose();
      dataDisposable.dispose();
      kittyGfx.dispose();
      kittyGfxRef.current = null;
      disposeWebgl();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      renderStateRef.current = {
        nodeId: '',
        lineCount: 0,
        status: '',
        reconcileState: '',
        readOnly: false,
      };
    };
  }, []);

  // Re-fit & auto-focus immediately when switching back to a kept-alive terminal tab
  useEffect(() => {
    if (!visible) return;
    const raf = requestAnimationFrame(() => {
      syncViewportRef.current?.();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  // Dynamically update xterm theme & report display facts to hc-core without resetting buffer
  useEffect(() => {
    const term = termRef.current;
    if (term) {
      term.options.theme = XTERM_THEMES[theme] ?? XTERM_THEMES.porcelain;
    }
    kittyGfxRef.current?.scheduleRender();
    const ws = wsRef.current;
    if (latestRef.current.liveMode && !serverObserveRef.current && ws && ws.readyState === WebSocket.OPEN) {
      const facts = getXtermDisplayFacts(theme);
      const cell = term ? measureXtermCellDeviceSize(term) : undefined;
      if (cell) lastSentCellRef.current = cell;
      ws.send(JSON.stringify({ type: 'facts', ...facts, ...(cell ? { cell } : {}) }));
    }
  }, [theme]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    // Real PTY streams emit proper CRLF & ANSI cursor sequences; only Demo mode needs convertEol
    term.options.convertEol = !liveWsUrl;
  }, [liveWsUrl]);

  // Real Live PTY WebSocket stream when connected to Central Daemon
  useEffect(() => {
    const term = termRef.current;
    setRevokedReason(null);
    setReconnectingAttempt(0);
    if (!liveWsUrl || !term) {
      wsRef.current?.close();
      wsRef.current = null;
      latestRef.current.onWsStatusChange?.('idle');
      return;
    }

    let disposed = false;
    let currentWs: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let prefixFlushTimer: number | null = null;
    let reconnectAttempt = 0;
    let intentionalPtyClosed = false;
    let revokedBy4001 = false;
    const MAX_RECONNECT_ATTEMPTS = 8;
    const kittySplitter = new KittyApcStreamSplitter();
    let attachSeq = 0;
    let attachedTerminal: string | null = null;
    let ptyReady = false;
    let emptyBufferReadyTimer: number | null = null;

    const isAtBottom = (): boolean => {
      const buf = term.buffer?.active;
      if (!buf) return true;
      return buf.viewportY >= Math.max(0, buf.baseY - 2);
    };

    const clearEmptyBufferReadyTimer = () => {
      if (emptyBufferReadyTimer !== null) {
        window.clearTimeout(emptyBufferReadyTimer);
        emptyBufferReadyTimer = null;
      }
    };

    const emitPresentation = (ready: boolean, terminalAddr: string | null) => {
      ptyReady = ready;
      attachedTerminal = terminalAddr;
      latestRef.current.onPtyPresentationChange?.({
        ready,
        attachedTerminal: terminalAddr,
        atBottom: isAtBottom(),
      });
    };

    const resetPresentation = () => {
      attachSeq += 1;
      clearEmptyBufferReadyTimer();
      emitPresentation(false, null);
    };

    const scrollDisposable = term.onScroll(() => {
      if (disposed || !ptyReady) return;
      latestRef.current.onPtyPresentationChange?.({
        ready: ptyReady,
        attachedTerminal,
        atBottom: isAtBottom(),
      });
    });

    const clearPrefixFlushTimer = () => {
      if (prefixFlushTimer !== null) {
        window.clearTimeout(prefixFlushTimer);
        prefixFlushTimer = null;
      }
    };

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const openSocket = (isReconnect: boolean) => {
      if (disposed) return;
      const reconnectAsObserver = isReconnect && serverObserveRef.current;
      if (!reconnectAsObserver) {
        serverObserveRef.current = false;
        observerGridRef.current = null;
        syncViewportRef.current?.();
      }

      const cols = Math.max(40, term.cols || 120);
      const rows = Math.max(12, term.rows || 36);
      lastSentSizeRef.current = { cols, rows };
      const sep = liveWsUrl.includes('?') ? '&' : '?';
      const facts = getXtermDisplayFacts(latestRef.current.theme);
      const cell = measureXtermCellDeviceSize(term);
      lastSentCellRef.current = cell ?? null;
      const cellQuery = cell ? `&cellW=${cell[0]}&cellH=${cell[1]}` : '';
      // Attach directly in interactive mode; daemon automatically falls back to observe=true if another window holds control,
      // while passing stable `window_id` lets the same window seamlessly inherit control after sleep/tunnel reconnect (ADR-0010 D3 §4).
      const winIdParam = encodeURIComponent(getStableWindowId());
      const fullUrl = `${liveWsUrl}${sep}cols=${cols}&rows=${rows}&history=500&observe=${reconnectAsObserver}&window_id=${winIdParam}&fg=${encodeURIComponent(facts.fg)}&bg=${encodeURIComponent(facts.bg)}&cursor=${encodeURIComponent(facts.cursor)}${cellQuery}`;

      if (!isReconnect) {
        term.reset();
        kittyGfxRef.current?.reset();
        kittyStateRef.current = { depth: 0, flags: 0 };
      }
      resetPresentation();
      latestRef.current.onWsStatusChange?.('connecting');

      const ws = new WebSocket(fullUrl);
      ws.binaryType = 'arraybuffer';
      currentWs = ws;
      wsRef.current = ws;
      intentionalPtyClosed = false;

      ws.onopen = () => {
        if (disposed || currentWs !== ws) return;
        reconnectAttempt = 0;
        setReconnectingAttempt(0);
        setRevokedReason(null);
        latestRef.current.onWsStatusChange?.('connected');
      };

      ws.onmessage = (ev) => {
        if (disposed || currentWs !== ws) return;
        if (ev.data instanceof ArrayBuffer) {
          clearPrefixFlushTimer();
          const segments = kittySplitter.push(new Uint8Array(ev.data));
          const kittyGfx = kittyGfxRef.current;
          const seqAtWrite = attachSeq;
          const termAddrAtWrite = attachedTerminal;
          let wroteData = false;
          for (const seg of segments) {
            if (seg.type === 'data') {
              wroteData = true;
              term.write(seg.bytes);
            } else if (kittyGfx) {
              // Answer `a=q` capability queries immediately so hc's image answer window never expires;
              // synchronize all placements/deletes with xterm's write queue so cursor/buffer positions match.
              if (!kittyGfx.handleQueryIfImmediate(seg.content)) {
                const payload = seg.content;
                term.write('', () => {
                  kittyGfx.handleCommand(payload);
                });
              }
            }
          }
          if (wroteData && !ptyReady && termAddrAtWrite) {
            clearEmptyBufferReadyTimer();
            term.write('', () => {
              if (disposed || seqAtWrite !== attachSeq || ptyReady) return;
              emitPresentation(true, termAddrAtWrite);
            });
          }
          if (kittySplitter.hasPendingPrefix()) {
            prefixFlushTimer = window.setTimeout(() => {
              prefixFlushTimer = null;
              const pending = kittySplitter.flushPendingPrefix();
              if (pending) term.write(pending);
            }, 16);
          }
          return;
        }
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data) as {
              type?: string;
              terminal?: string;
              observe?: boolean;
              cols?: number;
              rows?: number;
              reason?: string;
              message?: string;
            };
            if (msg.type === 'attached') {
              term.reset();
              kittySplitter.reset();
              clearPrefixFlushTimer();
              kittyGfxRef.current?.reset();
              kittyStateRef.current = { depth: 0, flags: 0 };
              const nextTerminalAddr =
                typeof msg.terminal === 'string' && msg.terminal.trim() ? msg.terminal.trim() : null;
              attachSeq += 1;
              const seqForAttach = attachSeq;
              clearEmptyBufferReadyTimer();
              emitPresentation(false, nextTerminalAddr);
              if (nextTerminalAddr) {
                emptyBufferReadyTimer = window.setTimeout(() => {
                  emptyBufferReadyTimer = null;
                  if (disposed || seqForAttach !== attachSeq || ptyReady) return;
                  emitPresentation(true, nextTerminalAddr);
                }, 350);
              }
              if (typeof msg.observe === 'boolean') {
                serverObserveRef.current = msg.observe;
                latestRef.current.onModeSync?.(msg.observe);
              }
              if (msg.observe) {
                observerGridRef.current = msg.cols && msg.rows ? { cols: msg.cols, rows: msg.rows } : null;
              } else {
                observerGridRef.current = null;
                if (msg.cols && msg.rows) {
                  lastSentSizeRef.current = { cols: msg.cols, rows: msg.rows };
                }
              }
              syncViewportRef.current?.();
              if (!msg.observe && containerRef.current?.offsetWidth) term.focus();
            } else if (msg.type === 'mode' && typeof msg.observe === 'boolean') {
              serverObserveRef.current = msg.observe;
              latestRef.current.onModeSync?.(msg.observe);
            } else if (msg.type === 'resize' && msg.cols && msg.rows && serverObserveRef.current) {
              observerGridRef.current = { cols: msg.cols, rows: msg.rows };
              syncViewportRef.current?.();
            } else if (msg.type === 'closed') {
              uploadRef.current?.abort();
              intentionalPtyClosed = true;
              resetPresentation();
              term.writeln(tr('\r\n{0}[hc PTY 流已关闭: {1}]{2}', DIM, msg.reason ?? 'closed', RST));
              latestRef.current.onWsStatusChange?.('closed');
            } else if (msg.type === 'error') {
              uploadRef.current?.abort();
              intentionalPtyClosed = true;
              resetPresentation();
              term.writeln(tr('\r\n{0}[PTY 错误] {1}{2}', RED, msg.message ?? 'unknown', RST));
              latestRef.current.onWsStatusChange?.('error');
            }
          } catch {
            term.write(ev.data);
          }
        }
      };

      ws.onerror = () => {
        if (disposed || currentWs !== ws) return;
        resetPresentation();
        latestRef.current.onWsStatusChange?.('error');
      };

      ws.onclose = (ev) => {
        if (wsRef.current === ws) {
          uploadRef.current?.abort();
          wsRef.current = null;
        }
        if (disposed || currentWs !== ws) return;
        resetPresentation();
        // ADR-0010 D3 §2: 4001 = client token revoked -> halt auto-reconnect and prompt user
        if (ev.code === 4001) {
          revokedBy4001 = true;
          setReconnectingAttempt(0);
          setRevokedReason(ev.reason || tr('当前客户端令牌已被远端 Muho Server 吊销'));
          term.writeln(
            tr('\r\n{0}[认证已吊销 (4001)] 当前客户端令牌已被远端 Muho Server 吊销，终端连接已终止。{1}', RED, RST),
          );
          latestRef.current.onWsStatusChange?.('closed');
          return;
        }
        // 4002 = superseded_by_reconnect (same window already attached cleanly), or underlying PTY exited
        if (ev.code === 4002 || intentionalPtyClosed) {
          setReconnectingAttempt(0);
          latestRef.current.onWsStatusChange?.('closed');
          return;
        }
        // Bounded exponential backoff auto-reconnect (ADR-0010 D3 §4): re-attaches with same `window_id`
        if (reconnectAttempt < MAX_RECONNECT_ATTEMPTS) {
          reconnectAttempt += 1;
          const delayMs = Math.min(8000, 1000 * 2 ** Math.min(reconnectAttempt - 1, 3));
          setReconnectingAttempt(reconnectAttempt);
          latestRef.current.onWsStatusChange?.('connecting');
          clearReconnectTimer();
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            openSocket(true);
          }, delayMs);
        } else {
          setReconnectingAttempt(0);
          term.writeln(
            tr('\r\n{0}[连接已断开] 等待 Muho Server 恢复后将自动续接终端，也可点击左下角手动重连。{1}', YELLOW, RST),
          );
          latestRef.current.onWsStatusChange?.('closed');
        }
      };
    };

    const onDaemonReconnected = () => {
      if (disposed || intentionalPtyClosed || revokedBy4001) return;
      if (
        currentWs &&
        (currentWs.readyState === WebSocket.OPEN || currentWs.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      clearReconnectTimer();
      reconnectAttempt = 0;
      setReconnectingAttempt(0);
      openSocket(true);
    };
    window.addEventListener(DAEMON_RECONNECTED_EVENT, onDaemonReconnected);

    // Wait for Tauri Desktop bridge info so the very first attach uses the authoritative `window_id`
    void waitForDesktopBridge().then(() => {
      if (!disposed) openSocket(false);
    });

    return () => {
      disposed = true;
      resetPresentation();
      scrollDisposable.dispose();
      window.removeEventListener(DAEMON_RECONNECTED_EVENT, onDaemonReconnected);
      clearReconnectTimer();
      clearPrefixFlushTimer();
      kittySplitter.reset();
      currentWs?.close();
      if (wsRef.current === currentWs) wsRef.current = null;
    };
  }, [liveWsUrl, node.hc.machine, node.hc.paneId, node.id]);

  // Render node TUI content & incremental updates (Demo / offline mode only)
  useEffect(() => {
    if (liveWsUrl) return;
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term) return;

    try {
      fit?.fit();
    } catch {
      // ignore
    }

    const prev = renderStateRef.current;
    const needsFullRender =
      prev.nodeId !== node.id ||
      prev.status !== node.status ||
      prev.reconcileState !== node.reconcileState ||
      prev.readOnly !== readOnly ||
      node.terminalLines.length < prev.lineCount;

    if (needsFullRender) {
      inputBufferRef.current = '';
      term.reset();
      writeBanner(term, node, bannerSubtitle);
      const cols = term.cols || 84;
      for (const line of node.terminalLines) {
        writeTerminalLine(term, line, cols);
      }
      writeInteractivePrompt(term, node, readOnly);
      term.scrollToBottom();
    } else if (node.terminalLines.length > prev.lineCount) {
      // Cleanly re-render from full state so bottom prompt stays crisp and aligned
      inputBufferRef.current = '';
      term.reset();
      writeBanner(term, node, bannerSubtitle);
      const cols = term.cols || 84;
      for (const line of node.terminalLines) {
        writeTerminalLine(term, line, cols);
      }
      writeInteractivePrompt(term, node, readOnly);
      term.scrollToBottom();
    }

    renderStateRef.current = {
      nodeId: node.id,
      lineCount: node.terminalLines.length,
      status: node.status,
      reconcileState: node.reconcileState,
      readOnly,
    };
  }, [node.id, node.terminalLines, node.status, node.reconcileState, readOnly, bannerSubtitle, liveWsUrl]);

  return (
    <div
      onClick={() => termRef.current?.focus()}
      onDragOverCapture={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        const allowed = canAttach && !uploadRef.current;
        event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
        setOverTerminal(allowed);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setOverTerminal(false);
        }
      }}
      onDropCapture={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        setDraggingFiles(false);
        if (Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
          flashCapturedToast(tr('请拖入文件，暂不支持文件夹'), 'error');
          return;
        }
        void attachFiles(Array.from(event.dataTransfer.files), 'drop');
      }}
      className="relative flex flex-1 min-h-0 flex-col bg-herdr-pane px-4 py-3 cursor-text"
    >
      <div ref={containerRef} className="herdr-xterm-host flex-1 min-h-0 overflow-hidden" />
      {canAttach && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            void attachFiles(files, 'picker');
          }}
        />
      )}
      {showFileHint && !hoveredLink &&
        !activeSelectionText && !pendingForwardPrompt && !capturedToast && (
        <div
          onClick={event => event.stopPropagation()}
          className="muho-popover absolute right-3 top-2 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-1 rounded-xl border border-strong bg-surface px-2 py-1.5 text-xs text-secondary shadow-lg"
        >
          <button
            type="button"
            className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-elevated cursor-pointer"
            onClick={() => { hideFileHint(); fileInputRef.current?.click(); }}
          >
            <Paperclip className="size-4 shrink-0 text-accent" />
            <span className="break-all">{tr('拖入本机文件，自动上传到 {0} 并插入路径', attachmentHost)}</span>
          </button>
          <button
            type="button"
            className="rounded-md p-1 text-muted hover:bg-elevated hover:text-primary cursor-pointer"
            aria-label={tr('关闭提示')}
            onClick={() => { rememberHint('attach'); hideFileHint(); }}
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {draggingFiles && (
        <div className={`pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-accent px-4 text-center text-sm font-medium text-primary motion-safe:transition-colors ${
          overTerminal ? 'bg-surface/95' : 'bg-surface/80 backdrop-blur-xs'
        }`}>
          <div className={`grid size-12 place-items-center rounded-2xl motion-safe:transition-transform ${
            overTerminal ? 'bg-accent scale-110' : 'bg-elevated text-accent'
          }`}>
            <FileUp className="size-6" />
          </div>
          <span className="mt-1 max-w-full truncate">{overTerminal
            ? tr('松开以上传到 {0} 并插入路径', attachmentHost)
            : tr('拖到这里，上传到 {0}', attachmentHost)}</span>
          <span className="text-xs text-secondary">{tr('每个文件最多 16 MiB')}</span>
        </div>
      )}
      {uploadProgress && (
        <div role="status" className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-lg border border-hairline bg-surface px-3 py-2 text-xs text-primary shadow-lg">
          {uploadProgress}
        </div>
      )}
      {revokedReason && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute inset-x-4 top-3 z-30 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-surface/95 px-3.5 py-2 text-[12px] text-rose-700 dark:text-rose-300 shadow-lg backdrop-blur-md"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="truncate">
              {tr('令牌已被远端 Server 吊销（')}{revokedReason}{tr('），请重新配对或切回本机 Server。')}
            </span>
          </div>
          {isTauriDesktop() && (
            <button
              type="button"
              onClick={() => {
                void invokeSwitchServer('local').catch(() => {});
              }}
              className="shrink-0 rounded-lg border border-rose-500/35 bg-rose-500/15 px-2.5 py-1 text-[11.5px] font-medium hover:bg-rose-500/25 cursor-pointer"
            >
              {tr('切回本机 (Local)')}
            </button>
          )}
        </div>
      )}
      {!revokedReason && reconnectingAttempt > 0 && (
        <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-surface/95 px-3 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 shadow-md backdrop-blur-md">
          <span>{tr('正在自动重连终端 (')}{reconnectingAttempt}/8)…</span>
        </div>
      )}
      {glossaryEnabled && onCaptureGlossaryTerm && activeSelectionText && (
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-3 right-4 z-20 flex items-center gap-1.5 rounded-full border border-strong bg-surface/95 px-2.5 py-1 text-[11px] shadow-lg backdrop-blur-md"
        >
          <BookMarked className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <span className="max-w-[140px] truncate font-mono-code text-primary">
            {activeSelectionText}
          </span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (captureCurrentSelection(false)) {
                termRef.current?.clearSelection();
              }
            }}
            title={tr('加入待解释术语清单（⌘E，或按住 {0} 拖选自动入篮）', formatGlossaryModifierLabel(glossaryTrigger))}
            className="inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-hairline cursor-pointer"
          >
            {tr('+ 入篮')}
            <span className="text-[10px] text-muted">⌘E</span>
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (captureCurrentSelection(true)) {
                termRef.current?.clearSelection();
              }
            }}
            title={tr('加入并立即调用只读解释 Agent 解答（⌘⇧E）')}
            className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 cursor-pointer"
          >
            <Sparkles className="h-3 w-3" />
            {tr('秒解')}
          </button>
        </div>
      )}
      {hoveredLink && !pendingForwardPrompt && !activeSelectionText && !draggingFiles && (
        <div className="pointer-events-none absolute bottom-2.5 left-3.5 z-20 flex max-w-[min(82%,560px)] items-center gap-1.5 rounded-lg border border-strong bg-surface/95 px-2.5 py-1 text-[11px] shadow-md backdrop-blur-md">
          <ExternalLink
            className={`h-3 w-3 shrink-0 ${
              hoveredLink.modifierHeld ? 'text-accent' : 'text-muted'
            }`}
          />
          <span
            className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium ${
              hoveredLink.modifierHeld
                ? 'bg-accent/15 text-accent'
                : 'bg-elevated text-secondary'
            }`}
          >
            {hoveredLink.direct === 'html'
              ? tr('点击在浏览器打开')
              : hoveredLink.direct === 'files'
                ? tr('点击在文件面板打开')
                : hoveredLink.forward
                  ? tr('{0} 点击转发到本机', isMacPlatform() ? '⌘' : 'Ctrl')
                  : hoveredLink.kind === 'path' && onOpenPathInFiles
                    ? tr('{0} 点击预览文件', isMacPlatform() ? '⌘' : 'Ctrl')
                    : isMacPlatform() ? tr('⌘ 点击打开') : tr('Ctrl 点击打开')}
          </span>
          <span className="truncate font-mono-code text-primary">{hoveredLink.display}</span>
        </div>
      )}
      {pendingForwardPrompt && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-3 left-3.5 right-3.5 z-30 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/40 bg-surface/95 px-3 py-2 text-[11.5px] shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Network className="h-3.5 w-3.5 shrink-0 text-sky-500" />
            <span className="text-primary">
              {tr('检测到远端回环链接')}{' '}
              <code className="font-mono-code text-sky-500">:{pendingForwardPrompt.targetPort}</code>
              {tr('，是否转发')} <span className="font-medium">{pendingForwardPrompt.serverName}</span> {tr('的端口到本机并打开？')}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={pendingForwardPrompt.busy}
              onClick={async () => {
                const prompt = pendingForwardPrompt;
                setPendingForwardPrompt((curr) => (curr ? { ...curr, busy: true } : null));
                try {
                  const created = await invokeStartPortForward({
                    serverId: prompt.serverId,
                    targetPort: prompt.targetPort,
                    targetMachine: prompt.targetMachine,
                  });
                  const localUrl = buildLocalhostForwardUrl(
                    created.localPort,
                    prompt.protocol,
                    prompt.pathSuffix,
                  );
                  rememberHint('ports');
                  await invokeLocalOpenUrl(localUrl);
                  setPendingForwardPrompt(null);
                  flashCapturedToast(
                    created.reassignedFrom
                      ? tr('已避让转发至 localhost:{0} 并打开', created.localPort)
                      : tr('已转发 localhost:{0} 并打开', created.localPort),
                  );
                } catch (err) {
                  setPendingForwardPrompt(null);
                  flashCapturedToast(
                    tr('转发失败：{0}', err instanceof Error ? err.message : String(err)),
                    'error',
                  );
                }
              }}
              className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {pendingForwardPrompt.busy ? tr('转发中…') : tr('转发并打开')}
            </button>
            <button
              type="button"
              onClick={async () => {
                const raw = pendingForwardPrompt.rawUrl;
                setPendingForwardPrompt(null);
                const copied = await copyTextToClipboard(raw);
                flashCapturedToast(copied ? tr('已复制原始链接') : tr('复制失败'), copied ? 'success' : 'error');
              }}
              className="rounded-lg border border-hairline bg-rail px-2 py-1 text-[11px] text-secondary hover:text-primary cursor-pointer"
            >
              {tr('仅复制')}
            </button>
            <button
              type="button"
              onClick={() => setPendingForwardPrompt(null)}
              className="rounded-lg px-1.5 py-1 text-[11px] text-muted hover:text-primary cursor-pointer"
            >
              {tr('取消')}
            </button>
          </div>
        </div>
      )}
      {capturedToast && (
        <div
          className={`pointer-events-none absolute top-3 right-4 z-20 flex items-center gap-1.5 rounded-full border bg-surface/95 px-3 py-1 text-[11px] font-medium shadow-md backdrop-blur-md ${
            capturedToast.tone === 'error'
              ? 'border-rose-500/35 text-rose-700 dark:text-rose-300'
              : 'border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          {capturedToast.tone === 'error' ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <Check className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="max-w-[min(380px,60vw)] break-words">{capturedToast.label}</span>
        </div>
      )}
    </div>
  );
});

XtermCanvas.displayName = 'XtermCanvas';
