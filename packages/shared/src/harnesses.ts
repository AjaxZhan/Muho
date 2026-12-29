/**
 * Canonical Single Source of Truth (SSOT) for all supported CLI coding harnesses.
 *
 * Adding a new harness starts here: TypeScript `Record<HarnessClient, ...>` checks
 * across `@muho/core`, `@muho/cli`, and `apps/web` ensure no adapter, updater,
 * skill sync root, or UI picker is silently missed.
 */

export const HARNESS_CLIENT_IDS = [
  'codex',
  'claude',
  'agy',
  'pi',
  'opencode',
  'kimi',
  'omp',
  'mcode',
] as const;

export type HarnessClient = (typeof HARNESS_CLIENT_IDS)[number];

export const HARNESS_TARGET_IDS = ['agents', ...HARNESS_CLIENT_IDS] as const;

export type HarnessTarget = (typeof HARNESS_TARGET_IDS)[number];

export interface HarnessDescriptor {
  readonly id: HarnessClient;
  readonly displayName: string;
  readonly shortLabel: string;
  readonly operatorLabel: string;
  readonly binary: string;
  readonly executableAliases: readonly string[];
  /** Human-readable no-approval flag hint (`null` when native default needs no flag). */
  readonly noApprovalHint: string | null;
  readonly resumeHint: string;
  readonly defaultEfforts: readonly string[];
  /** Home-relative directory whose presence signals the harness is installed. */
  readonly detectDir: string;
  /** Additional home-relative directories that also signal installation (e.g. before first run). */
  readonly altDetectDirs?: readonly string[];
  /** Home-relative harness-specific skills directory (`null` when only `~/.agents/skills` is used). */
  readonly skillsRelDir: string | null;
  /** Home-relative extra PATH directories needed to locate the harness binary. */
  readonly extraPathRelDirs: readonly string[];
  /** Representative demo model shown in offline/preview UI modes. */
  readonly demoModel: string;
}

export const HARNESS_DESCRIPTORS: Record<HarnessClient, HarnessDescriptor> = {
  codex: {
    id: 'codex',
    displayName: 'Codex CLI',
    shortLabel: 'Codex',
    operatorLabel: 'Codex',
    binary: 'codex',
    executableAliases: ['codex'],
    noApprovalHint: '--yolo',
    resumeHint: 'codex --no-daemon ... resume <id>',
    defaultEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    detectDir: '.codex',
    skillsRelDir: null,
    extraPathRelDirs: [],
    demoModel: 'gpt-5-codex',
  },
  claude: {
    id: 'claude',
    displayName: 'Claude Code',
    shortLabel: 'Claude',
    operatorLabel: 'Claude',
    binary: 'claude',
    executableAliases: ['claude', 'claude-code'],
    noApprovalHint: '--dangerously-skip-permissions',
    resumeHint: 'claude --resume <id>',
    defaultEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    detectDir: '.claude',
    skillsRelDir: '.claude/skills',
    extraPathRelDirs: [],
    demoModel: 'claude-4.5-sonnet',
  },
  agy: {
    id: 'agy',
    displayName: 'Antigravity (AGY)',
    shortLabel: 'Antigravity',
    operatorLabel: 'Antigravity',
    binary: 'agy',
    executableAliases: ['agy', 'antigravity'],
    noApprovalHint: '--dangerously-skip-permissions',
    resumeHint: 'agy --conversation <id>',
    defaultEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    detectDir: '.gemini/config',
    skillsRelDir: '.gemini/config/skills',
    extraPathRelDirs: [],
    demoModel: 'gemini-4-neon',
  },
  pi: {
    id: 'pi',
    displayName: 'Pi Agent',
    shortLabel: 'Pi',
    operatorLabel: 'Pi',
    binary: 'pi',
    executableAliases: ['pi', 'pi-coding-agent'],
    noApprovalHint: null,
    resumeHint: 'pi --session <id_or_path>',
    defaultEfforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    detectDir: '.pi/agent',
    skillsRelDir: '.pi/agent/skills',
    extraPathRelDirs: [],
    demoModel: 'anthropic/claude-sonnet-4',
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode',
    shortLabel: 'OpenCode',
    operatorLabel: 'OpenCode',
    binary: 'opencode',
    executableAliases: ['opencode'],
    noApprovalHint: 'allow',
    resumeHint: 'opencode --session <id>',
    defaultEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    detectDir: '.config/opencode',
    skillsRelDir: '.config/opencode/skills',
    extraPathRelDirs: [],
    demoModel: 'anthropic/claude-sonnet-4-5',
  },
  kimi: {
    id: 'kimi',
    displayName: 'Kimi Code',
    shortLabel: 'Kimi Code',
    operatorLabel: 'Kimi',
    binary: 'kimi',
    executableAliases: ['kimi', 'kimi-cli', 'kimi-code'],
    noApprovalHint: '--auto',
    resumeHint: 'kimi --session <id>',
    defaultEfforts: ['low', 'high', 'max'],
    detectDir: '.kimi-code',
    skillsRelDir: '.kimi-code/skills',
    extraPathRelDirs: ['.kimi-code/bin'],
    demoModel: 'kimi-code/k3',
  },
  omp: {
    id: 'omp',
    displayName: 'Oh My Pi (OMP)',
    shortLabel: 'OMP',
    operatorLabel: 'OMP',
    binary: 'omp',
    executableAliases: ['omp', 'oh-my-pi'],
    noApprovalHint: '--yolo',
    resumeHint: 'omp --session <id_or_path>',
    defaultEfforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent', 'auto'],
    detectDir: '.omp/agent',
    skillsRelDir: '.omp/agent/skills',
    extraPathRelDirs: ['.local/bin'],
    demoModel: 'anthropic/claude-sonnet-4-5',
  },
  mcode: {
    id: 'mcode',
    displayName: 'MiniMax Code',
    shortLabel: 'MiniMax',
    operatorLabel: 'MiniMax',
    binary: 'mcode',
    executableAliases: ['mcode', 'minimax', 'minimax-code'],
    noApprovalHint: 'hook:ordinary',
    resumeHint: 'mcode --session <id>',
    defaultEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    detectDir: '.minimax',
    altDetectDirs: ['.minimax-code'],
    skillsRelDir: '.minimax/skills',
    extraPathRelDirs: ['.minimax-code/bin'],
    demoModel: 'minimax/MiniMax-M2.5',
  },
};

export const HARNESS_CLI_ENUM_TEXT = HARNESS_CLIENT_IDS.join('|');

const HARNESS_CLIENT_SET: ReadonlySet<string> = new Set<string>(HARNESS_CLIENT_IDS);

const HARNESS_ALIAS_MAP: ReadonlyMap<string, HarnessClient> = new Map(
  HARNESS_CLIENT_IDS.flatMap((id) =>
    HARNESS_DESCRIPTORS[id].executableAliases.map((alias) => [alias.toLowerCase(), id] as const),
  ),
);

export function isHarnessClient(value: unknown): value is HarnessClient {
  return typeof value === 'string' && HARNESS_CLIENT_SET.has(value);
}

/**
 * Resolves a binary path, process name, or alias (e.g. `/usr/local/bin/omp`, `oh-my-pi`,
 * `claude-code`, `kimi.exe`) to its canonical `HarnessClient`, or `null` if unrelated.
 */
export function resolveHarnessClientAlias(raw: string | null | undefined): HarnessClient | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return null;
  const baseRaw = (trimmed.split(/[\\/]/).pop() ?? trimmed).replace(/\.(exe|cmd|bat)$/i, '');
  const base = baseRaw.replace(/^-+/, '').toLowerCase();
  if (!base) return null;
  return HARNESS_ALIAS_MAP.get(base) ?? null;
}
