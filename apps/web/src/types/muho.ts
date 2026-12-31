export const THEME_IDS = ['porcelain', 'paper', 'obsidian', 'espresso', 'nordic', 'frost', 'frost-light'] as const;
export type ThemeId = typeof THEME_IDS[number];

export function isThemeId(value: unknown): value is ThemeId {
  return THEME_IDS.some(id => id === value);
}

export function isFrostTheme(theme?: ThemeId): boolean {
  return theme === 'frost' || theme === 'frost-light';
}

export type NodeStatus =
  | 'working'
  | 'need_human'
  | 'blocked'
  | 'idle'
  | 'done'
  | 'disconnected';

export type ReconcileState =
  | 'synced'
  | 'stopped'
  | 'missing'
  | 'drifted'
  | 'machine_offline'
  | 'orphaned';

export type HarnessClient = 'codex' | 'claude' | 'agy' | 'pi' | 'opencode' | 'kimi' | 'omp' | 'mcode';

export type ConsoleTab = 'topology' | 'kanban' | 'files' | 'audit';

export type MissionFileScope = 'shared' | `node:${string}`;

export interface MissionFileEntry {
  name: string;
  path: string;
  type: 'dir' | 'file' | 'symlink';
  symlinkTargetKind?: 'dir' | 'file' | 'broken' | 'outside_root';
  size: number;
  mtimeMs: number;
  readable: boolean;
}

export interface MissionFileListResponse {
  scope: MissionFileScope;
  machine: string;
  rootPath: string;
  path: string;
  entries: MissionFileEntry[];
  truncated: boolean;
  totalCount: number;
}

export type MissionFileReadStatus = 'ok' | 'too_large' | 'binary' | 'image';

export interface MissionFileReadResponse {
  scope: MissionFileScope;
  machine: string;
  path: string;
  absPath: string;
  isExternal?: boolean;
  name: string;
  size: number;
  mtimeMs: number;
  maxPreviewBytes: number;
  status: MissionFileReadStatus;
  isMarkdown?: boolean;
  language?: string;
  lineCount?: number;
  content?: string;
}

export interface MissionFileWriteResponse {
  scope: MissionFileScope;
  machine: string;
  path: string;
  absPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  lineCount: number;
  etag?: string;
}

export interface MissionFileJumpTarget {
  missionId: string;
  scope: MissionFileScope;
  /** Optional FilesTab left-pane mode: `'browse'` (directory tree) or `'git'` (Git changes & commits). */
  mode?: 'browse' | 'git';
  /** Relative POSIX path inside the scope root; omit or empty to just open the root tree. */
  path?: string;
  /** Optional fallback relative path in Mission `shared/` when a terminal relative `shared/...` path is missing in the node workspace. */
  fallbackSharedPath?: string;
  /** Optional explicit external absolute/`~/` path referenced in terminal output (single-file read-only). */
  externalPath?: string;
  /** Optional 1-based line number to scroll into view and highlight. */
  line?: number;
  /** Optional Markdown heading anchor fragment (without leading `#`). */
  anchor?: string;
  /** Monotonic nonce so repeated jumps to the same file/line still re-trigger focus. */
  nonce: number;
}

export type WorkspaceSplitPane =
  | { kind: 'node'; nodeId: string }
  | { kind: 'files' }
  | { kind: 'activity' }
  | null;

export interface CompanionFilesSnapshot {
  scope: MissionFileScope;
  mode: 'browse' | 'git';
  path?: string;
  externalPath?: string;
}

export type GitChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted';

export interface GitChangedFileItem {
  path: string;
  origPath?: string;
  status: GitChangeStatus;
  staged?: boolean;
  unstaged?: boolean;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  timestampMs: number;
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface GitBranchComparison {
  baseBranch: string;
  commitCount: number;
  files: GitChangedFileItem[];
}

export interface GitWorkspaceOverview {
  isGit: boolean;
  machine: string;
  workspacePath: string;
  repoRoot: string | null;
  branch: string | null;
  headSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  workingFiles: GitChangedFileItem[];
  commits: GitCommitSummary[];
  branchComparison: GitBranchComparison | null;
  fetchedAt: number;
}

export interface GitCommitDetail {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  author: string;
  timestampMs: number;
  files: GitChangedFileItem[];
}

export interface GitFileDiffResponse {
  mode: 'working' | 'commit' | 'branch';
  path: string;
  sha?: string;
  baseBranch?: string;
  status: GitChangeStatus;
  binary: boolean;
  truncated: boolean;
  diff: string;
  additions: number;
  deletions: number;
}

export interface TerminalLine {
  id: string;
  time: string;
  kind:
    | 'prompt'
    | 'cmd'
    | 'stdout'
    | 'stderr'
    | 'agent'
    | 'muho'
    | 'tool'
    | 'human'
    | 'warning'
    | 'success';
  text: string;
}

export interface QueuedMessage {
  id: string;
  status?: 'pending' | 'queued' | 'delivering';
  from: string;
  text: string;
  timestamp: string;
  expectsReply: boolean;
  source: 'terminal' | 'diff_comment' | 'agent';
  meta?: string;
}

export interface SessionMirrorEvent {
  lineOffset: number;
  timestamp: string;
  type: 'session_meta' | 'tool_call' | 'tool_result' | 'assistant' | 'mcp_comm' | 'user';
  summary: string;
  rawJson: string;
}

export interface DiffLine {
  lineNumOld: number | null;
  lineNumNew: number | null;
  type: 'context' | 'add' | 'del' | 'hunk';
  content: string;
}

export interface DiffFile {
  path: string;
  language: string;
  fileStatus: 'modified' | 'untracked' | 'added';
  additions: number;
  deletions: number;
  summary: string;
  lines: DiffLine[];
}

export interface DiffComment {
  id: string;
  missionId: string;
  nodeId: string;
  filePath: string;
  side: 'old' | 'new';
  lineNumber: number;
  content: string;
  timestamp: string;
  deliveryStatus: 'delivered' | 'queued' | 'steer';
}

export type NodeSpawnMachines = 'self' | 'all' | string[];

export interface NodePermissions {
  spawn_machines: NodeSpawnMachines;
}

export type NodeResumeOptions =
  | { fresh?: boolean; sessionId?: never; bindingVersion?: never }
  | { sessionId: string; bindingVersion: number; fresh?: never };

export interface MuhoNode {
  id: string;
  /** Optional editable display name shown in UI; falls back to `id` when unset. */
  name?: string;
  description: string;
  parent: string | null;
  hc: {
    machine: string;
    space: string;
    tag: string;
    paneId: string | null;
  };
  workspace: {
    path: string;
    effectivePath?: string;
    inheritFrom?: string;
    isolation?: 'none' | 'git-worktree';
    description: string;
  };
  agent: {
    client: HarnessClient;
    sessionId: string;
    role: string;
    config?: {
      model?: string;
      effort?: string;
    };
  } | null;
  sessionBindingState?: 'confirmed' | 'pending_new' | 'conflict' | 'child_view' | 'invalid_child' | null;
  bindingVersion?: number;
  /** Detected active application running inside the node (e.g. `agy`, `codex`, `bun`, `python`); null means plain Terminal. */
  runningApp?: string | null;
  /** Local Harness CLI version active when this node's terminal was launched/resumed. */
  harnessVersion?: string | null;
  /** Currently installed local Harness CLI version on the Muho Server host. */
  installedHarnessVersion?: string | null;
  /** Latest upstream Harness CLI version known from cache/check (when available). */
  latestHarnessVersion?: string | null;
  /** True when the live local node is still running an older Harness binary than what is installed locally. */
  harnessVersionStale?: boolean;
  /** True when an Agent Node's CLI process exited or fell back to a bare shell (e.g. after reboot). */
  agentLost?: boolean;
  idleReleasedAt?: number | null;
  agentLostReason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null;
  nodeRole?: 'normal' | 'dispatcher' | 'review';
  lifecycle?: 'normal' | 'ephemeral';
  ownership?: 'managed' | 'adopted';
  permissions?: NodePermissions;
  interruptReason?: string | null;
  autoResumeAttempts?: number;
  status: NodeStatus;
  statusReason?: string;
  /** Latest known hc-core turn counter for this node. */
  lastTurn?: number;
  /** Unique ID minted by Daemon for the current live `done` completion. */
  completionId?: string | null;
  /** Completion ID acknowledged by a human Operator/UI client. */
  seenCompletionId?: string | null;
  /** True when live `done` observation is still pending binding/event confirmation (pause auto-ack). */
  completionPending?: boolean;
  /** Process-scoped monotonic state commit version from Daemon. */
  statusVersion?: number;
  /** Process-instance ID that issued `statusVersion`. */
  daemonInstanceId?: string | null;
  /** True only when talking to a legacy Daemon whose snapshot omits `completion_id` entirely. */
  legacyCompletionMode?: boolean;
  /** Explicit ask-human requests can stay open while the terminal continues working. */
  hasPendingRequest?: boolean;
  /** Epoch milliseconds of the most recent known activity for this node. */
  lastActiveAt?: number;
  reconcileState: ReconcileState;
  reconcileNote?: string;
  queuedMessages: QueuedMessage[];
  deliveryHold?: string | null;
  terminalLines: TerminalLine[];
  sessionMirror: SessionMirrorEvent[];
  diffs?: {
    lastTurn: DiffFile[];
    taskAll: DiffFile[];
  };
}

export type KanbanStatus = 'backlog' | 'todo' | 'running' | 'review' | 'done';

export type CardComplexity = 'low' | 'medium' | 'high';
export type CardAcceptanceType = 'dispatcher_quick' | 'review_agent' | 'ask_human';
export type NodeLifecycle = 'normal' | 'ephemeral';

export interface KanbanField {
  key: string;
  label: string;
  options?: string[];
  builtIn?: boolean;
}

export interface KanbanCard {
  requirement?: {
    revision: string;
    reviewer?: string;
    proposers?: string[];
    approved?: boolean;
    reason?: string;
    request?: string;
    inboxId?: string;
    answer?: string;
    claim?: { id: string; targetNode: string };
    review?: { verdict: string; evidence: string; scope?: string; acceptance?: string; question?: string };
  };
  id: string;
  title: string;
  status: KanbanStatus;
  priority: 'P0' | 'P1' | 'P2';
  assigneeNodeId: string | null;
  summary: string;
  complexity?: CardComplexity | null;
  tMachine?: string | null;
  tWorkspace?: string | null;
  dependsOn?: string[];
  acceptanceType?: CardAcceptanceType;
  acceptanceCriteria?: string | null;
  lifecycle?: NodeLifecycle;
  reworkCount?: number;
  updatedAt: string;
  version: number;
  customValues: Record<string, string>;
}

export interface GlobalModelProfile {
  id: string;
  client: HarnessClient;
  model_name: string;
  effort?: string;
  description: string;
}

export interface DispatcherDefaults {
  client: HarnessClient;
  model?: string;
  effort?: string;
}

export interface DiscoveredModelEntry {
  id: string;
  label?: string;
  supportedEfforts: string[];
  defaultEffort?: string;
  effortEmbedded?: boolean;
}

export interface HarnessModelDiscoveryResult {
  client: HarnessClient;
  available: boolean;
  source: string;
  defaultModel?: string;
  defaultEfforts: string[];
  models: DiscoveredModelEntry[];
  probedAt: number;
}

export interface MissionSchedulerConfig {
  enabled: boolean;
  dispatcher_node: string;
  max_concurrent_nodes: number;
  max_rework_rounds: number;
}

export interface MissionRecoveryConfig {
  auto_resume: boolean;
  max_attempts: number;
}

export interface MissionSchedulerStatus {
  dispatcherExists: boolean;
  dispatcherStatus: string | null;
  activeExecutionNodes: string[];
  activeCount: number;
  availableSlots: number;
  readyTodoCount: number;
  blockedByDepsCount: number;
}

export interface ArchivedSessionItem {
  archive_id: string;
  mission_id: string;
  origin_mission_deleted: boolean;
  title: string;
  summary: string;
  tags: string[];
  origin_node_id: string;
  kanban_card_id: string | null;
  client: HarnessClient;
  session_id: string | null;
  rollout_path: string | null;
  mirror_path: string | null;
  machine: string;
  workspace_path: string;
  effective_workspace_path: string;
  isolation: 'none' | 'git-worktree';
  worktree_preserved: boolean;
  model: string | null;
  effort: string | null;
  resume_mode: 'native' | 'snapshot_only';
  archived_at: string;
}

export type DeliveryType =
  | 'delegate'
  | 'queued'
  | 'delivered'
  | 'steer'
  | 'kanban'
  | 'reconcile'
  | 'system';

export interface AuditEvent {
  id: string;
  ts?: number;
  timestamp: string;
  from: string;
  to: string;
  deliveryType: DeliveryType;
  summary: string;
  payload: Record<string, unknown>;
  hcTrace: {
    machine: string;
    pane: string;
    statusAtSend: string;
    action: string;
  };
  relatedNodeId?: string;
}

export interface InboxQuickAction {
  id: string;
  label: string;
  primary?: boolean;
  replyText: string;
  appendAgentsMd?: string;
  openDiffNodeId?: string;
  machineLoginTarget?: string;
}

export interface InboxItem {
  id: string;
  nodeId: string;
  escalatedFrom?: string;
  kind?: 'need_human' | 'blocked_dialog' | 'error' | 'machine_offline' | 'drift';
  title: string;
  summary: string;
  detail: string;
  severity: 'urgent' | 'confirm';
  timestamp: string;
  resolved: boolean;
  autoResolved?: boolean;
  resolvedNote?: string;
  quickActions: InboxQuickAction[];
}

export interface KnowledgeLink {
  name: string;
  location: string;
}

export function nodeDisplayName(node: { id: string; name?: string | null }): string {
  return node.name?.trim() || node.id;
}

/** True when a node is in `done` and its current completion has not yet been acknowledged. */
export function isNodeDoneUnread(
  node: Pick<MuhoNode, 'status' | 'completionId' | 'seenCompletionId' | 'completionPending'>,
): boolean {
  if (node.status !== 'done') return false;
  if (node.completionPending) return true;
  if (!node.completionId) return true;
  return node.seenCompletionId !== node.completionId;
}

/**
 * Unified visual status selector: maps acknowledged `done` completions to grey `idle`
 * without mutating business `node.status` (preserving completion rates, lastActiveAt, and delivery logic).
 */
export function getNodeDisplayStatus(
  node: Pick<MuhoNode, 'status' | 'completionId' | 'seenCompletionId' | 'completionPending'>,
): NodeStatus {
  if (node.status === 'done' && !isNodeDoneUnread(node)) {
    return 'idle';
  }
  return node.status;
}

export type MissionTemplate = 'general' | 'research';

export interface OverleafConfig {
  projectUrl: string;
  machine: string;
  directory: string;
  nodeId?: string;
  intervalMinutes: number;
  autoSync: boolean;
}

export interface OverleafBinding extends OverleafConfig {
  nodeId: string;
  generation: string;
  state: 'pending' | 'ready' | 'paused' | 'error';
  projectName?: string;
  rootDoc?: string;
  error?: string;
}

export function normalizeMissionTemplate(value: unknown): MissionTemplate {
  return value === 'research' ? 'research' : 'general';
}

export interface Mission {
  /** Process-instance ID of the Daemon that produced this snapshot. */
  daemonInstanceId?: string | null;
  id: string;
  name: string;
  template?: MissionTemplate;
  overleaf?: OverleafBinding | null;
  status?: 'active' | 'paused';
  background: string;
  agentsMd: string;
  knowledge: KnowledgeLink[];
  scheduler?: MissionSchedulerConfig;
  recovery?: MissionRecoveryConfig;
  schedulerStatus?: MissionSchedulerStatus;
  nodes: MuhoNode[];
  kanbanFields: KanbanField[];
  kanbanCards: KanbanCard[];
  auditEvents: AuditEvent[];
  inboxItems: InboxItem[];
  createdAt: string;
  /** Epoch milliseconds of the most recent known activity across the mission. */
  lastActiveAt?: number;
}

export interface ToastNotice {
  id: string;
  title: string;
  description?: string;
  tone: 'info' | 'success' | 'warning';
  actionLabel?: string;
  onAction?: () => void;
}

export interface OperatorDefaults {
  client: HarnessClient | 'terminal';
  model?: string;
  effort?: string;
  cwd?: string;
}

export interface OperatorSession {
  id: string;
  title: string;
  client: HarnessClient | 'terminal';
  model: string | null;
  effort: string | null;
  cwd: string;
  hcSpace: string;
  hcTag: string;
  hcAddress: string | null;
  hcStatus: 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'stopped';
  agentLost?: boolean;
  agentLostReason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null;
  sessionId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** ADR-0009: Top-level Device / Machine & Global Skill Sync UI models. */
export type HarnessTarget = 'agents' | HarnessClient;

export type HarnessLinkStatus =
  | 'synced'
  | 'local_unmanaged'
  | 'outdated'
  | 'missing'
  | 'removed'
  | 'error';

export interface HarnessSkillLinkState {
  harness: HarnessTarget;
  target_path: string;
  status: HarnessLinkStatus;
  detail?: string;
}

export type MachineSkillStatus =
  | 'synced'
  | 'outdated'
  | 'missing'
  | 'offline'
  | 'disabled'
  | 'conflict'
  | 'error';

export interface MachineSkillSyncState {
  machine: string;
  skill_id: string;
  status: MachineSkillStatus;
  remote_tree_hash: string | null;
  expected_tree_hash: string;
  harnesses: HarnessSkillLinkState[];
  synced_at: string | null;
  error?: string;
}

export interface MachineSkillsSummary {
  enabled: number;
  synced: number;
  pending: number;
  conflict: number;
  error: number;
}

export interface MachineOverview {
  name: string;
  connection_control?: 'enabled' | 'disabled' | 'unconfirmed';
  is_hub: boolean;
  state: 'connected' | 'connecting' | 'needs_login' | 'unreachable';
  target?: string | null;
  host?: string | null;
  hc_version?: string | null;
  via?: boolean;
  temporary?: boolean;
  session?: string | null;
  since_ms?: number | null;
  keeps_running_after_logout?: boolean | null;
  why?: string | null;
  platform?: string | null;
  home_dir?: string | null;
  installed_harnesses: HarnessClient[];
  active_node_count: number;
  total_node_count: number;
  skills_summary: MachineSkillsSummary;
  skill_states: MachineSkillSyncState[];
  last_probed_at: string | null;
}

export interface SshHostSuggestion {
  alias: string;
  hostname: string | null;
  user: string | null;
  port: number | null;
  already_added: boolean;
}

export interface MachineGpuProcess {
  pid: number;
  name: string;
  memory_bytes: number | null;
}

export interface MachineGpuInfo {
  index: number;
  name: string;
  vendor: 'nvidia' | 'amd' | 'apple' | 'intel' | 'other';
  driver_version: string | null;
  utilization_percent: number | null;
  memory_used_bytes: number | null;
  memory_total_bytes: number | null;
  temperature_c: number | null;
  power_draw_w: number | null;
  power_limit_w: number | null;
  cores: number | null;
  processes: MachineGpuProcess[];
}

export interface MachineDiskInfo {
  mount: string;
  filesystem: string;
  total_bytes: number;
  used_bytes: number;
  available_bytes: number;
  usage_percent: number;
}

export interface MachineProcessInfo {
  pid: number;
  user: string;
  cpu_percent: number;
  mem_percent: number;
  rss_bytes: number;
  state: string | null;
  elapsed: string | null;
  name: string;
  command: string;
}

export interface MachineTelemetry {
  machine: string;
  collected_at: string;
  online: boolean;
  error?: string | null;
  system: {
    hostname: string | null;
    model: string | null;
    os_name: string | null;
    kernel: string | null;
    arch: string | null;
    uptime_seconds: number | null;
    ip_addresses: string[];
    username: string | null;
  };
  cpu: {
    model: string | null;
    cores_logical: number | null;
    cores_physical: number | null;
    usage_percent: number | null;
    user_percent: number | null;
    system_percent: number | null;
    load_avg: [number, number, number] | null;
  };
  memory: {
    total_bytes: number | null;
    used_bytes: number | null;
    available_bytes: number | null;
    usage_percent: number | null;
    swap_total_bytes: number | null;
    swap_used_bytes: number | null;
  };
  gpus: MachineGpuInfo[];
  disks: MachineDiskInfo[];
  processes: MachineProcessInfo[];
  process_count: number | null;
}

export interface SkillSource {
  type: 'builtin' | 'git' | 'local_copy' | 'manual';
  repo_url?: string;
  subpath?: string;
  ref?: string;
  commit?: string;
  local_origin?: string;
}

export interface ManagedSkill {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  enabled: boolean;
  source: SkillSource;
  file_count: number;
  total_bytes: number;
  tree_hash: string;
  target_machines: 'all' | string[];
  updated_at: string;
}

export interface GitInspectedSkill {
  id: string;
  name: string;
  description: string;
  subpath: string;
  file_count: number;
  total_bytes: number;
  already_managed: boolean;
}

export interface GitInspectResponse {
  repo_url: string;
  ref: string;
  commit: string;
  skills: GitInspectedSkill[];
}

export interface LocalSkillCandidate {
  id: string;
  name: string;
  description: string;
  path: string;
  source_dir: string;
  file_count: number;
  total_bytes: number;
  already_managed: boolean;
}

export interface SkillDetailResponse {
  skill: ManagedSkill;
  content: string;
  files: Array<{ relPath: string; size: number }>;
  machine_states: Array<{
    machine: string;
    is_hub: boolean;
    machine_state: 'connected' | 'connecting' | 'needs_login' | 'unreachable';
    state: MachineSkillSyncState;
  }>;
}

export type GlossaryTriggerModifier = 'meta' | 'alt' | 'shift' | 'meta+alt';
export type GlossaryScope = 'mission' | 'global';
export type GlossaryStatus = 'queued' | 'explaining' | 'done' | 'error';

export interface GlossaryDefaults {
  enabled: boolean;
  client: HarnessClient;
  model?: string;
  effort?: string;
  trigger_modifier: GlossaryTriggerModifier;
  context_lines: number;
  default_scope: GlossaryScope;
  custom_instructions?: string;
}

export interface GlossaryItem {
  id: string;
  mission_id: string | null;
  term: string;
  normalized_term: string;
  status: GlossaryStatus;
  context_snippet: string;
  source_node_id: string | null;
  source_client: string | null;
  source_workspace: string | null;
  user_note: string;
  summary: string;
  context_meaning: string;
  example: string;
  tags: string[];
  aliases: string[];
  explained_by_client: string | null;
  explained_by_model: string | null;
  error_message: string | null;
  user_edited: boolean;
  created_at: number;
  updated_at: number;
  explained_at: number | null;
}

export interface TerminalTermCapture {
  term: string;
  contextSnippet: string;
  sourceNodeId?: string | null;
  sourceClient?: string | null;
  sourceWorkspace?: string | null;
  explainImmediately?: boolean;
}

export interface NodeGitSyncStatus {
  repoRoot?: string | null;
  fetchFailed?: boolean;
  isGit: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  fetchedAt: number | null;
  checkedAt: number;
  machine: string;
  workspacePath: string;
}

export interface MissionGitSyncStatus {
  isGit: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  fetchedAt: number | null;
  nodeId: string;
}

export interface GitSyncStatusMap {
  byNode: Record<string, NodeGitSyncStatus>;
  byMission: Record<string, MissionGitSyncStatus>;
}

// ============================================================================
// ADR-0011: Global SuperAgent Console & Cross-Mission Live Attention Types
// ============================================================================

export interface SuperAgentConfig {
  client: HarnessClient;
  model?: string;
  effort?: string;
  auto_rotate_turns: number;
  proactive_callbacks: boolean;
}

export type SuperAgentHcStatus = 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'stopped';

export interface SuperAgentRuntimeState {
  pause_id?: string | null;
  queued_prompts?: number;
  client: HarnessClient;
  model: string | null;
  effort: string | null;
  cwd: string;
  hc_space: string;
  hc_tag: string;
  hc_address: string | null;
  hc_status: SuperAgentHcStatus;
  session_id: string | null;
  epoch_turns: number;
  auto_rotate_turns: number;
  proactive_callbacks: boolean;
  active_tracks: number;
  agent_lost: boolean;
  agent_lost_reason: string | null;
  harness_version?: string | null;
  installed_harness_version?: string | null;
  latest_harness_version?: string | null;
  harness_version_stale?: boolean;
}

export interface SuperAgentMention {
  raw: string;
  kind?: 'mission' | 'node';
  mission_id: string;
  node_id: string | null;
}

export type SuperAgentEntryRole = 'user' | 'assistant' | 'action' | 'event';
export type SuperAgentEntryKind =
  | 'chat'
  | 'tool_loop'
  | 'delivery_track'
  | 'delegation_event'
  | 'silent_ack'
  | 'system';
export type SuperAgentEntryVisibility = 'visible' | 'folded';

export interface BotTask {
  missionId: string;
  cardId: string;
  roundId: string;
  canCancel?: boolean;
  goal: string;
  targetNode: string;
  status: string;
  receipt?: string;
  messageId?: string;
  reason?: string;
  acceptance?: string;
  conclusion?: string;
  evidence?: string;
  pending?: string[];
  missing?: string[];
}

export interface SuperAgentEntry {
  id: string;
  reply_to_id: string | null;
  epoch_session_id: string | null;
  role: SuperAgentEntryRole;
  kind: SuperAgentEntryKind;
  visibility: SuperAgentEntryVisibility;
  content: string;
  focus_mission_id: string | null;
  focus_node_id: string | null;
  linked_message_id: string | null;
  meta: Record<string, unknown>;
  created_at: number;
}

export function botReplyPreview(entry: SuperAgentEntry): string {
  const preview = entry.meta.preview;
  return entry.kind === 'delivery_track' && typeof preview === 'string' && preview
    ? preview
    : entry.content;
}

export interface GlobalLiveAttentionItem {
  id: string;
  missionId: string;
  missionName: string;
  nodeId: string | null;
  nodeName: string | null;
  kind: 'need_human' | 'blocked_dialog' | 'error' | 'machine_offline' | 'drift';
  title: string;
  summary: string;
  question: string;
  options: string[];
  status: 'open' | 'resolved';
  autoResolved: boolean;
  resolutionText: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface Activity24hBucket {
  bucketTs: number;
  busyMs: number;
  runs: number;
  retries: number;
  errors: number;
  events: number;
  score: number;
}

export interface Activity24hSummary {
  windowStartTs: number;
  windowEndTs: number;
  generatedAt: number;
  missionId: string | null;
  totals: {
    busyMs: number;
    runs: number;
    retries: number;
    errors: number;
    events: number;
    activeHours: number;
  };
  buckets: Activity24hBucket[];
}
