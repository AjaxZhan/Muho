import { tr } from '../i18n';
import type { HarnessClient } from '../types/muho';

export const HARNESS_CLIENTS: readonly HarnessClient[] = [
  'codex',
  'claude',
  'agy',
  'pi',
  'opencode',
  'kimi',
  'omp',
  'mcode',
] as const;

export const VALID_HARNESS_CLIENTS: ReadonlySet<HarnessClient> = new Set(HARNESS_CLIENTS);

export interface WebHarnessMeta {
  readonly id: HarnessClient;
  readonly displayName: string;
  readonly shortLabel: string;
  readonly compactLabel: string;
  readonly terminalLabel: string;
  readonly cmd: string;
  readonly aliases: readonly string[];
  readonly dotClass: string;
  readonly textColorClass: string;
  readonly accentAnsi: string;
  readonly noApprovalMeta: string | null;
  readonly resumeHint: string;
  readonly fallbackEfforts: readonly string[];
  readonly demoModel: string;
  readonly iconKind: 'cpu' | 'sparkles' | 'bot' | 'terminal';
}

export const HARNESS_UI_META: Record<HarnessClient, WebHarnessMeta> = {
  codex: {
    id: 'codex',
    displayName: 'Codex CLI',
    shortLabel: 'Codex',
    compactLabel: 'Codex',
    terminalLabel: 'Codex CLI',
    cmd: 'codex',
    aliases: ['codex'],
    dotClass: 'bg-blue-500',
    textColorClass: 'text-blue-600 dark:text-blue-400',
    accentAnsi: '\x1b[94m',
    noApprovalMeta: '--yolo',
    resumeHint: 'codex --no-daemon ... resume <id>',
    fallbackEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    demoModel: 'gpt-5-codex',
    iconKind: 'cpu',
  },
  claude: {
    id: 'claude',
    displayName: 'Claude Code',
    shortLabel: 'Claude',
    compactLabel: 'Claude',
    terminalLabel: 'Claude Code',
    cmd: 'claude',
    aliases: ['claude', 'claude-code'],
    dotClass: 'bg-amber-500',
    textColorClass: 'text-amber-600 dark:text-amber-400',
    accentAnsi: '\x1b[33m',
    noApprovalMeta: '--dangerously-skip-permissions',
    resumeHint: 'claude --resume <id>',
    fallbackEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    demoModel: 'claude-4.5-sonnet',
    iconKind: 'sparkles',
  },
  agy: {
    id: 'agy',
    displayName: 'Antigravity (AGY)',
    shortLabel: 'Antigravity',
    compactLabel: 'AGY',
    terminalLabel: 'Antigravity CLI',
    cmd: 'agy',
    aliases: ['agy', 'antigravity'],
    dotClass: 'bg-violet-500',
    textColorClass: 'text-violet-600 dark:text-violet-400',
    accentAnsi: '\x1b[95m',
    noApprovalMeta: '--dangerously-skip-permissions',
    resumeHint: 'agy --conversation <id>',
    fallbackEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    demoModel: 'gemini-4-neon',
    iconKind: 'sparkles',
  },
  pi: {
    id: 'pi',
    displayName: 'Pi Agent',
    shortLabel: 'Pi',
    compactLabel: 'Pi',
    terminalLabel: 'Pi Agent',
    cmd: 'pi',
    aliases: ['pi', 'pi-coding-agent'],
    dotClass: 'bg-cyan-500',
    textColorClass: 'text-cyan-600 dark:text-cyan-400',
    accentAnsi: '\x1b[96m',
    noApprovalMeta: null,
    resumeHint: 'pi --session <id_or_path>',
    fallbackEfforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    demoModel: 'anthropic/claude-sonnet-4',
    iconKind: 'bot',
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode',
    shortLabel: 'OpenCode',
    compactLabel: 'OpenCode',
    terminalLabel: 'OpenCode CLI',
    cmd: 'opencode',
    aliases: ['opencode'],
    dotClass: 'bg-emerald-500',
    textColorClass: 'text-emerald-600 dark:text-emerald-400',
    accentAnsi: '\x1b[92m',
    noApprovalMeta: 'allow',
    resumeHint: 'opencode --session <id>',
    fallbackEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    demoModel: 'anthropic/claude-sonnet-4-5',
    iconKind: 'terminal',
  },
  kimi: {
    id: 'kimi',
    displayName: 'Kimi Code',
    shortLabel: 'Kimi Code',
    compactLabel: 'Kimi',
    terminalLabel: 'Kimi Code CLI',
    cmd: 'kimi',
    aliases: ['kimi', 'kimi-cli', 'kimi-code'],
    dotClass: 'bg-rose-500',
    textColorClass: 'text-rose-600 dark:text-rose-400',
    accentAnsi: '\x1b[31m',
    noApprovalMeta: '--auto',
    resumeHint: 'kimi --session <id>',
    fallbackEfforts: ['low', 'high', 'max'],
    demoModel: 'kimi-code/k3',
    iconKind: 'sparkles',
  },
  omp: {
    id: 'omp',
    displayName: 'Oh My Pi (OMP)',
    shortLabel: 'OMP',
    compactLabel: 'OMP',
    terminalLabel: 'Oh My Pi (OMP)',
    cmd: 'omp',
    aliases: ['omp', 'oh-my-pi'],
    dotClass: 'bg-teal-500',
    textColorClass: 'text-teal-600 dark:text-teal-400',
    accentAnsi: '\x1b[36m',
    noApprovalMeta: '--yolo',
    resumeHint: 'omp --session <id_or_path>',
    fallbackEfforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent', 'auto'],
    demoModel: 'anthropic/claude-sonnet-4-5',
    iconKind: 'bot',
  },
  mcode: {
    id: 'mcode',
    displayName: 'MiniMax Code',
    shortLabel: 'MiniMax',
    compactLabel: 'MCode',
    terminalLabel: 'MiniMax Code',
    cmd: 'mcode',
    aliases: ['mcode', 'minimax', 'minimax-code'],
    dotClass: 'bg-fuchsia-500',
    textColorClass: 'text-fuchsia-600 dark:text-fuchsia-400',
    accentAnsi: '\x1b[95m',
    noApprovalMeta: 'hook:ordinary',
    resumeHint: 'mcode --session <id>',
    fallbackEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    demoModel: 'minimax/MiniMax-M2.5',
    iconKind: 'sparkles',
  },
};

const ALIAS_LOOKUP: ReadonlyMap<string, HarnessClient> = new Map(
  HARNESS_CLIENTS.flatMap((id) =>
    HARNESS_UI_META[id].aliases.map((alias) => [alias.toLowerCase(), id] as const),
  ),
);

export function resolveWebHarnessAlias(raw: string | null | undefined): HarnessClient | null {
  if (!raw) return null;
  const cleaned = (raw.trim().split(/[\\/]/).pop() ?? '')
    .replace(/\.(exe|cmd|bat)$/i, '')
    .toLowerCase();
  if (!cleaned) return null;
  return ALIAS_LOOKUP.get(cleaned) ?? null;
}

export function getHarnessDotOptions(): Array<{
  value: HarnessClient;
  label: string;
  dotClass: string;
}> {
  return HARNESS_CLIENTS.map((id) => ({
    value: id,
    label: HARNESS_UI_META[id].shortLabel,
    dotClass: HARNESS_UI_META[id].dotClass,
  }));
}

export function getHarnessDetailOptions(): Array<{
  value: HarnessClient;
  label: string;
  meta: string;
}> {
  return HARNESS_CLIENTS.map((id) => ({
    value: id,
    label: HARNESS_UI_META[id].displayName,
    get meta() {
      return HARNESS_UI_META[id].noApprovalMeta ?? tr('原生免审批');
    },
  }));
}

export function getHarnessDisplayOptions(): Array<{
  value: HarnessClient;
  label: string;
}> {
  return HARNESS_CLIENTS.map((id) => ({
    value: id,
    label: HARNESS_UI_META[id].displayName,
  }));
}
