import { stripVTControlCharacters } from 'node:util';
import type { HcClient, HcTerminal } from '@muho/hc-client';

export interface WorkspaceTrustMatch {
  matched: true;
  keys: string[];
  kind: 'agy' | 'claude' | 'codex' | 'generic';
  selectedOption: 'affirmative' | 'negative';
}

export interface WorkspaceTrustConfirmResult {
  confirmed: boolean;
  keys?: string[];
  kind?: WorkspaceTrustMatch['kind'];
}

const BUSY_OR_NON_TRUST_GUARD_RE =
  /\b(?:esc\s+to\s+(?:interrupt|stop)|allow\s+once|allow\s+always|allow\s+for\s+this\s+session|run\s+command|approve\s+command|bash\s+command|allow\s+bash|allow\s+edit|allow\s+write|sign\s+in|api\s+key|authenticate|mcp\s+server|do\s+you\s+want\s+to\s+run)\b/i;

const TRUST_QUESTION_PATTERNS: Array<{ kind: WorkspaceTrustMatch['kind']; re: RegExp }> = [
  {
    kind: 'agy',
    re: /\bdo\s+you\s+trust\s+the\s+contents\s+of\s+this\s+project\?/i,
  },
  {
    kind: 'claude',
    re: /\b(?:do\s+you\s+trust\s+the\s+files\s+in\s+this\s+folder\?|is\s+this\s+a\s+project\s+you\s+created\s+or\s+one\s+you\s+trust\?)/i,
  },
  {
    kind: 'codex',
    re: /\bdo\s+you\s+trust\s+the\s+contents\s+of\s+this\s+directory\?/i,
  },
  {
    kind: 'generic',
    re: /\b(?:trust\s+this\s+(?:folder|directory|workspace|project)\??|do\s+you\s+trust\s+(?:this\s+(?:folder|directory|workspace|project)|the\s+(?:files|contents)\s+(?:in|of)\s+this\s+(?:folder|directory|workspace|project))\??)/i,
  },
];

const CURSOR_PREFIX_RE = /^[>❯›●▸*]\s*/;
const AFFIRMATIVE_OPTION_RE =
  /^(?:[>❯›●▸*]\s*)?(?:\d+[.)]\s*)?(?:yes,?\s*(?:i\s+trust(?:\s+this\s+(?:folder|directory|workspace|project))?|proceed|continue)|trust\s+this\s+(?:folder|directory|workspace|project)|trust\s+(?:folder|directory|workspace))\b/i;
const NEGATIVE_OPTION_RE =
  /^(?:[>❯›●▸*]\s*)?(?:\d+[.)]\s*)?(?:no,?\s*(?:exit|quit|don'?t\s+trust|cancel)|exit|quit|don'?t\s+trust)\b/i;

const MAX_NAV_STEPS = 3;

/**
 * Strictly detects an interactive workspace/folder trust confirmation prompt on a terminal screen
 * (e.g. Antigravity `agy`, Claude Code `claude`, Codex `codex`, or similar TUI harnesses).
 *
 * Returns the exact key sequence needed to select and confirm the affirmative trust option:
 * - `['enter']` when the affirmative option already has the selection cursor (e.g. `agy`: `> Yes, I trust this folder`)
 * - `['down', 'enter']` / `['up', 'enter']` when the negative option is focused by default
 *   (e.g. `claude --dangerously-skip-permissions`: `❯ No, exit` above `Yes, I trust this folder`)
 *
 * Fails closed (`null`) if:
 * - Any non-trust / tool-approval / auth / busy footer marker is present
 * - No explicit folder/workspace trust question is present
 * - No affirmative trust option is present or cursor focus is ambiguous
 */
export function detectWorkspaceTrustPrompt(rawScreen: string): WorkspaceTrustMatch | null {
  if (!rawScreen) return null;
  const cleaned = stripVTControlCharacters(rawScreen);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-30);

  if (lines.length === 0) return null;

  const fullText = lines.join('\n');
  if (BUSY_OR_NON_TRUST_GUARD_RE.test(fullText)) {
    return null;
  }

  let matchedKind: WorkspaceTrustMatch['kind'] | null = null;
  let questionLineIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const pattern of TRUST_QUESTION_PATTERNS) {
      if (pattern.re.test(line)) {
        matchedKind = pattern.kind;
        questionLineIdx = i;
        break;
      }
    }
    if (questionLineIdx >= 0) break;
  }

  if (!matchedKind || questionLineIdx < 0) {
    return null;
  }

  const options: Array<{ role: 'affirmative' | 'negative'; selected: boolean }> = [];
  for (let i = questionLineIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    const selected = CURSOR_PREFIX_RE.test(line);
    if (AFFIRMATIVE_OPTION_RE.test(line)) {
      options.push({ role: 'affirmative', selected });
    } else if (NEGATIVE_OPTION_RE.test(line)) {
      options.push({ role: 'negative', selected });
    }
  }

  const affirmativeIdx = options.findIndex((o) => o.role === 'affirmative');
  if (affirmativeIdx < 0) {
    return null;
  }

  const selectedIndices = options
    .map((o, idx) => (o.selected ? idx : -1))
    .filter((idx) => idx >= 0);

  // Fail closed if selection cursor is missing or ambiguous across multiple options.
  if (selectedIndices.length !== 1) {
    return null;
  }

  const selectedIdx = selectedIndices[0]!;
  const selectedOpt = options[selectedIdx]!;
  if (selectedOpt.role === 'affirmative') {
    return {
      matched: true,
      keys: ['enter'],
      kind: matchedKind,
      selectedOption: 'affirmative',
    };
  }

  const delta = affirmativeIdx - selectedIdx;
  if (delta === 0 || Math.abs(delta) > MAX_NAV_STEPS) {
    return null;
  }

  const dirKey = delta > 0 ? 'down' : 'up';
  const keys = [...Array(Math.abs(delta)).fill(dirKey), 'enter'];
  return {
    matched: true,
    keys,
    kind: matchedKind,
    selectedOption: 'negative',
  };
}

interface TrustAttemptRecord {
  attempts: number;
  lastAttemptAt: number;
}

/**
 * Rate-limited startup workspace-trust auto-confirmer for Muho-managed terminals.
 * Only operates on live terminals at `turn === 0` (startup before first turn completes),
 * never touches adopted terminals, and enforces strict per-address cooldown & attempt caps.
 */
export class WorkspaceTrustAutoConfirmer {
  private readonly records = new Map<string, TrustAttemptRecord>();
  private readonly inflight = new Map<string, Promise<WorkspaceTrustConfirmResult>>();
  private readonly maxAttempts: number;
  private readonly cooldownMs: number;
  private readonly startupWindowMs: number;

  constructor(options?: {
    maxAttempts?: number;
    cooldownMs?: number;
    startupWindowMs?: number;
  }) {
    this.maxAttempts = options?.maxAttempts ?? 2;
    this.cooldownMs = options?.cooldownMs ?? 1500;
    this.startupWindowMs = options?.startupWindowMs ?? 120_000;
  }

  canAttempt(
    term: HcTerminal,
    options?: { ownership?: string | null; recentLaunchAtMs?: number | null; nowMs?: number },
  ): boolean {
    if (term.state !== 'live') return false;
    if (term.turn !== 0) return false;
    if (options?.ownership === 'adopted') return false;
    const state = term.status?.state ?? null;
    if (state !== null && state !== 'blocked') return false;

    const now = options?.nowMs ?? Date.now();
    // When status is `null` (cold start before OSC 7501), restrict strictly to the startup window.
    if (state === null) {
      const launchAt =
        typeof options?.recentLaunchAtMs === 'number'
          ? options.recentLaunchAtMs
          : typeof term.created_ms === 'number'
            ? term.created_ms
            : null;
      if (launchAt !== null && now - launchAt > this.startupWindowMs) {
        return false;
      }
    }

    const rec = this.records.get(term.address);
    if (rec) {
      if (rec.attempts >= this.maxAttempts) return false;
      if (now - rec.lastAttemptAt < this.cooldownMs) return false;
    }
    return true;
  }

  async tryConfirm(
    hc: HcClient,
    term: HcTerminal,
    options?: { ownership?: string | null; recentLaunchAtMs?: number | null; nowMs?: number },
  ): Promise<WorkspaceTrustConfirmResult> {
    if (typeof hc.terminalKeys !== 'function') return { confirmed: false };
    if (!this.canAttempt(term, options)) return { confirmed: false };

    const existing = this.inflight.get(term.address);
    if (existing) return existing;

    const promise = this.runConfirm(hc, term, options).finally(() => {
      if (this.inflight.get(term.address) === promise) {
        this.inflight.delete(term.address);
      }
    });
    this.inflight.set(term.address, promise);
    return promise;
  }

  private async runConfirm(
    hc: HcClient,
    term: HcTerminal,
    options?: { ownership?: string | null; recentLaunchAtMs?: number | null; nowMs?: number },
  ): Promise<WorkspaceTrustConfirmResult> {
    if (!this.canAttempt(term, options) || typeof hc.terminalKeys !== 'function') {
      return { confirmed: false };
    }
    const screen = await hc.terminalRead(term.address, 30).catch(() => '');
    const match = detectWorkspaceTrustPrompt(screen);
    if (!match) {
      return { confirmed: false };
    }
    // Re-check terminal state right before injecting keys so we never send Enter after the prompt closed.
    const latest = await hc.terminalGet(term.address).catch(() => null);
    if (!latest || !this.canAttempt(latest, options)) {
      return { confirmed: false };
    }
    const now = options?.nowMs ?? Date.now();
    const prev = this.records.get(term.address);
    this.records.set(term.address, {
      attempts: (prev?.attempts ?? 0) + 1,
      lastAttemptAt: now,
    });
    if (this.records.size > 512) {
      const oldestKey = this.records.keys().next().value;
      if (oldestKey !== undefined) this.records.delete(oldestKey);
    }
    await hc.terminalKeys(term.address, match.keys);
    return { confirmed: true, keys: match.keys, kind: match.kind };
  }

  forget(address: string): void {
    this.records.delete(address);
  }
}
