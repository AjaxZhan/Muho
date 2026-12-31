import { type MessageKey, tr, getLocale } from '../i18n';
import { VALID_HARNESS_CLIENTS } from '../config/harnesses';
import {
  Activity24hSummary,
  ArchivedSessionItem,
  AuditEvent,
  CardAcceptanceType,
  CardComplexity,
  DeliveryType,
  DiffFile,
  DiffLine,
  DispatcherDefaults,
  GitBranchComparison,
  GitChangedFileItem,
  GitChangeStatus,
  GitCommitDetail,
  GitCommitSummary,
  GitFileDiffResponse,
  GitInspectResponse,
  GitSyncStatusMap,
  GitWorkspaceOverview,
  GlossaryDefaults,
  GlossaryItem,
  GlobalLiveAttentionItem,
  GlobalModelProfile,
  HarnessClient,
  HarnessModelDiscoveryResult,
  InboxItem,
  KanbanCard,
  KanbanField,
  KanbanStatus,
  LocalSkillCandidate,
  MachineOverview,
  MachineTelemetry,
  ManagedSkill,
  Mission,
  MissionFileEntry,
  MissionFileListResponse,
  MissionFileReadResponse,
  MissionFileReadStatus,
  MissionFileScope,
  MissionFileWriteResponse,
  MissionRecoveryConfig,
  MissionSchedulerConfig,
  MissionTemplate,
  type OverleafConfig,
  MuhoNode,
  normalizeMissionTemplate,
  NodeLifecycle,
  NodeResumeOptions,
  NodeStatus,
  OperatorDefaults,
  OperatorSession,
  QueuedMessage,
  ReconcileState,
  SessionMirrorEvent,
  SkillDetailResponse,
  SshHostSuggestion,
  SuperAgentConfig,
  BotTask,
  SuperAgentEntry,
  SuperAgentEntryKind,
  SuperAgentEntryRole,
  SuperAgentEntryVisibility,
  SuperAgentHcStatus,
  SuperAgentMention,
  SuperAgentRuntimeState,
} from '../types/muho';

export interface DaemonMachineInfo {
  name: string;
  state: 'connecting' | 'connected' | 'needs_login' | 'unreachable';
  target?: string | null;
  host?: string | null;
  via?: boolean;
  why?: string | null;
}

export interface HerdrSpaceInfo {
  id: string;
  name: string;
}

export interface HcLiveTerminalInfo {
  address: string;
  machine: string;
  name: string | null;
  title: string | null;
  cwd: string;
  state: 'live' | 'finished';
  status: string | null;
  argv: string[];
  pid: number | null;
  where: string | null;
  herdrSpaceId: string | null;
  herdrSpaceName: string | null;
  herdrTag: string | null;
  herdrTab: string | null;
  managedBy: { missionId: string; nodeId: string | null } | null;
  ownership: string | null;
}

export interface AdoptTerminalInput {
  address: string;
  node_id?: string;
  parent?: string | null;
  description?: string;
  space?: string;
  tag?: string;
}

export interface DirectoryListingResult {
  machine: string;
  path: string;
  parent: string | null;
  home: string | null;
  dirs: Array<{ name: string; path: string; accessible?: boolean }>;
  fallback_from?: string;
}

export type MuhoRuntimeMode =
  | 'desktop_sidecar'
  | 'standalone_binary'
  | 'supervised'
  | 'dev_source';

export interface SystemInfoResult {
  version: string;
  commitSha: string | null;
  buildTime: string | null;
  repo: string;
  platform: string;
  arch: string;
  runtimeMode: MuhoRuntimeMode;
  pid: number;
  startedAt: number;
  uptimeSec: number;
  host: string;
  port: number;
  url: string;
  publicUrl?: string | null;
  headless?: boolean;
  serverId?: string;
  serverMachineId?: string;
  serverDisplayName?: string;
  muhoHome: string;
  webDistDir: string | null;
  execPath: string;
  canRestart: boolean;
  canSelfUpdate: boolean;
}

export interface ServerIdentityInfo {
  server_id: string;
  machine_id: string;
  display_name: string;
}

export interface ServerClientTokenItem {
  id: string;
  name: string;
  client_machine_id: string | null;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  active: boolean;
}

export interface ServerPairingResult {
  ok: boolean;
  pairing_uri: string;
  code: string;
  expires_at: number;
  identity: ServerIdentityInfo;
}

export interface DaemonRestartResult {
  ok: boolean;
  restarting: boolean;
  alreadyScheduled?: boolean;
  runtimeMode: MuhoRuntimeMode;
  oldPid: number;
  oldStartedAt: number;
}

export interface HcRemoteMachineVersion {
  name: string;
  state: 'connecting' | 'connected' | 'needs_login' | 'unreachable';
  hcVersion: string | null;
  outdated: boolean;
}

export interface HcUpdateCheckResult {
  checkedAt: number;
  releasesUrl: string;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  liveTerminals: number;
  finishedTerminals: number;
  updating: boolean;
  remoteMachines: HcRemoteMachineVersion[];
  error: string | null;
}

export interface HcUpdateApplyResult {
  ok: boolean;
  previousVersion: string | null;
  currentVersion: string | null;
  remoteResults: Array<{
    machine: string;
    ok: boolean;
    hcVersion?: string | null;
    error?: string;
  }>;
}

export type HarnessInstallMethod =
  | 'npm'
  | 'pnpm'
  | 'bun'
  | 'homebrew'
  | 'uv'
  | 'native'
  | 'unknown';

export type HarnessVersionCheckSource = 'npm' | 'github' | 'self_managed' | 'none';

export interface StaleHarnessNodeRef {
  kind: 'node' | 'superagent';
  missionId: string | null;
  missionName: string | null;
  nodeId: string;
  nodeName: string;
  client: HarnessClient;
  runningVersion: string;
  installedVersion: string;
  status: string;
}

export interface HarnessUpdateEntry {
  client: HarnessClient;
  displayName: string;
  binary: string;
  installed: boolean;
  binaryPath: string | null;
  resolvedPath: string | null;
  installMethod: HarnessInstallMethod;
  currentVersion: string | null;
  latestVersion: string | null;
  versionCheckSource: HarnessVersionCheckSource;
  updateAvailable: boolean;
  canAutoUpdate: boolean;
  updateCommand: string;
  installCommand: string;
  updating: boolean;
  runningNodeCount: number;
  staleNodes: StaleHarnessNodeRef[];
  lastUpdateOutput: string | null;
  lastUpdatedAt: number | null;
  error: string | null;
}

export interface HarnessUpdateCheckResult {
  checkedAt: number;
  harnesses: HarnessUpdateEntry[];
  updateAvailableCount: number;
  staleNodeCount: number;
}

export interface HarnessUpdateApplyResult {
  ok: boolean;
  client: HarnessClient;
  previousVersion: string | null;
  currentVersion: string | null;
  updated: boolean;
  command: string;
  output: string;
  error: string | null;
  entry: HarnessUpdateEntry;
}

export interface HarnessRefreshNodesResult {
  ok: boolean;
  client: HarnessClient;
  refreshed: number;
  failed: number;
  skippedWorkingCount: number;
  results: Array<{
    kind: 'node' | 'superagent';
    missionId: string | null;
    nodeId: string;
    ok: boolean;
    error?: string;
  }>;
}

export type MuhoUpdatePhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'ready_to_restart'
  | 'error';

export interface MuhoUpdateStatus {
  phase: MuhoUpdatePhase;
  progressPercent: number;
  bytesDownloaded: number;
  totalBytes: number;
  currentVersion: string;
  latestVersion: string | null;
  installedVersion: string | null;
  updateAvailable: boolean;
  canSelfUpdate: boolean;
  runtimeMode: MuhoRuntimeMode;
  repo: string;
  target: string;
  checkedAt: number | null;
  release: {
    version: string;
    tagName: string;
    name: string;
    body: string;
    publishedAt: string | null;
    htmlUrl: string;
    prerelease: boolean;
    asset: { name: string; url: string; size: number } | null;
    checksumAsset: { name: string; url: string; size: number } | null;
  } | null;
  config: {
    autoCheck: boolean;
    channel: 'stable' | 'prerelease';
    skippedVersion: string | null;
  };
  message: string | null;
  error: string | null;
}

export interface NotificationConfig {
  enabled: boolean;
  sound: string;
  events: {
    nodeCompleted: boolean;
    nodeBlocked: boolean;
    nodeError: boolean;
    inboxCreated: boolean;
    operatorCompleted: boolean;
  };
}

export interface NotificationHistoryEntry {
  id: string;
  ts: number;
  type:
    | 'node_completed'
    | 'node_blocked'
    | 'node_error'
    | 'inbox_created'
    | 'operator_completed'
    | 'test';
  title: string;
  subtitle: string | null;
  body: string;
  missionId: string | null;
  nodeId: string | null;
  delivered: boolean;
  error: string | null;
}

export interface NotificationStatusResult {
  supported: boolean;
  platform: string;
  provider: 'desktop_native' | 'macos_osascript' | 'windows_sound' | 'unsupported';
  config: NotificationConfig;
  recent: NotificationHistoryEntry[];
}

export interface ListeningPortInfo {
  port: number;
  processName: string;
  pid: number | null;
  addresses: string[];
  machine: string;
}

export interface ListeningPortsResponse {
  ok: boolean;
  machine: string;
  supported: boolean;
  ports: ListeningPortInfo[];
}

export function normalizeListeningPortsResponse(raw: unknown): ListeningPortsResponse {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const machine = typeof obj.machine === 'string' && obj.machine.trim() ? obj.machine.trim() : 'local';
  const supported = Boolean(obj.supported);
  const rawPorts = Array.isArray(obj.ports) ? obj.ports : [];
  const ports: ListeningPortInfo[] = [];
  for (const item of rawPorts) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const port = Number(rec.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const processName =
      typeof rec.processName === 'string' && rec.processName.trim() ? rec.processName.trim() : 'unknown';
    const pidVal = Number(rec.pid);
    const pid = Number.isInteger(pidVal) && pidVal > 0 ? pidVal : null;
    const addresses = Array.isArray(rec.addresses)
      ? rec.addresses.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : [];
    const entryMachine =
      typeof rec.machine === 'string' && rec.machine.trim() ? rec.machine.trim() : machine;
    ports.push({ port, processName, pid, addresses, machine: entryMachine });
  }
  return {
    ok: obj.ok !== false,
    machine,
    supported,
    ports,
  };
}

export interface DaemonHealthResult {
  ok: boolean;
  daemon?: {
    pid: number;
    url: string;
    port: number;
    startedAt?: number;
    version?: string;
    runtimeMode?: MuhoRuntimeMode;
  } | null;
  hc?: { version: string; live: number; finished: number; pid: number } | null;
  serverIdentity?: { server_id: string; machine_id: string; display_name: string } | null;
  machines: DaemonMachineInfo[];
  herdrSpaces?: HerdrSpaceInfo[];
  cwd?: string;
  homeDir?: string;
}

export interface DaemonReconcileEntry {
  nodeId: string;
  state: ReconcileState;
  hcAddress: string | null;
  action: string;
  detail: string;
}

export interface DaemonReconcileResult {
  before: DaemonReconcileEntry[];
  applied: Array<{ nodeId: string; action: string; hcAddress: string }>;
  after: DaemonReconcileEntry[];
}

export interface DaemonTurnDiffResponse {
  scope: 'last_turn' | 'full';
  baseRef: string;
  headRef: string;
  diff: string;
  files: Array<{ status: string; path: string }>;
}

export interface ArchivedMission {
  id: string;
  name: string;
  nodeCount: number;
  archivedAt: number;
}

export interface RawDaemonSnapshot {
  daemon_instance_id?: string;
  mission: {
    id: string;
    name: string;
    template?: MissionTemplate | string;
    overleaf?: Mission['overleaf'];
    rootPath: string;
    status: string;
    background: string;
    knowledge: Array<{ name: string; location: string }>;
    scheduler?: MissionSchedulerConfig;
    recovery?: MissionRecoveryConfig;
    createdAt: number;
    updatedAt: number;
  };
  schedulerStatus?: {
    dispatcherExists: boolean;
    dispatcherStatus: string | null;
    activeExecutionNodes: string[];
    activeCount: number;
    availableSlots: number;
    readyTodoCards: unknown[];
    blockedByDepsCards: unknown[];
  };
  nodes: Array<{
    id: string;
    name?: string | null;
    parent: string | null;
    description: string;
    node_role?: 'normal' | 'dispatcher' | 'review';
    lifecycle?: NodeLifecycle;
    ownership?: 'managed' | 'adopted';
    permissions?: { spawn_machines: 'self' | 'all' | string[] };
    interrupt_reason?: string | null;
    auto_resume_attempts?: number;
    hc: { machine: string; space: string; tag: string; address: string | null };
    workspace: {
      path: string;
      effective_path: string;
      isolation: 'none' | 'git-worktree';
      inherit_from: string | null;
    };
    agent: {
      client: HarnessClient;
      session_id: string | null;
      role: string;
      config?: { model?: string; effort?: string };
    } | null;
    running_app?: string | null;
    agent_lost?: boolean;
    agent_lost_reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null;
    idle_released_at?: number | null;
    session_id: string | null;
    session_binding_state?: MuhoNode['sessionBindingState'];
    binding_version?: number;
    reconcile_state: ReconcileState;
    hc_status: string | null;
    hc_status_detail?: { state?: string; kind?: string | null; msg?: string } | null;
    hc_live?: boolean;
    last_turn: number;
    completion_id?: string | null;
    seen_completion_id?: string | null;
    completion_pending?: boolean;
    status_version?: number;
    queued_messages: number;
    delivery_hold?: string | null;
    harness_version?: string | null;
    installed_harness_version?: string | null;
    latest_harness_version?: string | null;
    harness_version_stale?: boolean;
  }>;
  kanban: {
    schema: {
      columns: string[];
      fields: Array<{ name: string; type: 'text' | 'enum'; values?: string[]; default?: string }>;
    };
    cards: Array<{
      id: string;
      title: string;
      status: string;
      priority: 'P0' | 'P1' | 'P2';
      assignee_node: string | null;
      complexity?: CardComplexity | null;
      t_machine?: string | null;
      t_workspace?: string | null;
      depends_on?: string[];
      acceptance_type?: CardAcceptanceType;
      acceptance_criteria?: string | null;
      lifecycle?: NodeLifecycle;
      requirement?: KanbanCard['requirement'];
      rework_count?: number;
      fields: Record<string, unknown>;
      artifacts: string[];
      version: number;
      updated_at: string;
    }>;
  };
  inbox: Array<{
    id: string;
    nodeId: string | null;
    kind: string;
    title: string;
    summary: string;
    question: string;
    options: string[];
    status: 'open' | 'resolved';
    autoResolved?: boolean;
    resolutionText: string | null;
    createdAt: number;
  }>;
  messages: Array<{
    id: string;
    fromNode: string;
    toNode: string;
    body: string;
    kind: string;
    relation: string;
    deliveryMode: string;
    expectsReply: boolean;
    status: string;
    createdAt: number;
  }>;
  events: Array<{
    id: string;
    ts: number;
    actorNode: string;
    targetNode: string | null;
    kind: string;
    payloadJson: string;
  }>;
  agentsMd: string;
  machines?: DaemonMachineInfo[];
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function inferLang(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    py: 'python',
    tex: 'latex',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    json: 'json',
    sh: 'shell',
    rs: 'rust',
  };
  return map[ext] ?? 'text';
}

export function parseUnifiedDiffPatchLines(rawPatch: string): DiffLine[] {
  if (!rawPatch || !rawPatch.trim()) return [];
  const rawLines = rawPatch.split('\n');
  const lines: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line === undefined) continue;
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('similarity index') ||
      line.startsWith('rename from') ||
      line.startsWith('rename to') ||
      line.startsWith('Binary files ')
    ) {
      continue;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      const hunk = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk?.[1] && hunk[2]) {
        oldLine = Number.parseInt(hunk[1], 10);
        newLine = Number.parseInt(hunk[2], 10);
      }
      lines.push({ lineNumOld: null, lineNumNew: null, type: 'hunk', content: line });
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+')) {
      lines.push({
        lineNumOld: null,
        lineNumNew: newLine++,
        type: 'add',
        content: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      lines.push({
        lineNumOld: oldLine++,
        lineNumNew: null,
        type: 'del',
        content: line.slice(1),
      });
    } else if (line.startsWith('\\ No newline at end of file')) {
      continue;
    } else if (line.startsWith(' ') || line === '') {
      // Skip trailing empty line after final newline
      if (i === rawLines.length - 1 && line === '') continue;
      lines.push({
        lineNumOld: oldLine++,
        lineNumNew: newLine++,
        type: 'context',
        content: line.startsWith(' ') ? line.slice(1) : line,
      });
    }
  }
  return lines;
}

const VALID_GIT_STATUSES = new Set<GitChangeStatus>([
  'modified',
  'added',
  'deleted',
  'renamed',
  'untracked',
  'conflicted',
]);

function normalizeGitChangedFile(raw: unknown): GitChangedFileItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const path = typeof obj.path === 'string' ? obj.path : '';
  if (!path) return null;
  const rawStatus = typeof obj.status === 'string' ? obj.status : 'modified';
  const status: GitChangeStatus = VALID_GIT_STATUSES.has(rawStatus as GitChangeStatus)
    ? (rawStatus as GitChangeStatus)
    : 'modified';
  return {
    path,
    ...(typeof obj.origPath === 'string' && obj.origPath ? { origPath: obj.origPath } : {}),
    status,
    ...(typeof obj.staged === 'boolean' ? { staged: obj.staged } : {}),
    ...(typeof obj.unstaged === 'boolean' ? { unstaged: obj.unstaged } : {}),
    additions: typeof obj.additions === 'number' && Number.isFinite(obj.additions) ? obj.additions : 0,
    deletions: typeof obj.deletions === 'number' && Number.isFinite(obj.deletions) ? obj.deletions : 0,
    ...(obj.binary === true ? { binary: true } : {}),
  };
}

function normalizeGitCommitSummary(raw: unknown): GitCommitSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const sha = typeof obj.sha === 'string' ? obj.sha : '';
  if (!sha) return null;
  return {
    sha,
    shortSha: typeof obj.shortSha === 'string' && obj.shortSha ? obj.shortSha : sha.slice(0, 7),
    subject: typeof obj.subject === 'string' ? obj.subject : '',
    author: typeof obj.author === 'string' ? obj.author : '',
    timestampMs: typeof obj.timestampMs === 'number' && Number.isFinite(obj.timestampMs) ? obj.timestampMs : 0,
    filesChanged:
      typeof obj.filesChanged === 'number' && Number.isFinite(obj.filesChanged) ? obj.filesChanged : 0,
    additions: typeof obj.additions === 'number' && Number.isFinite(obj.additions) ? obj.additions : 0,
    deletions: typeof obj.deletions === 'number' && Number.isFinite(obj.deletions) ? obj.deletions : 0,
  };
}

export function normalizeGitWorkspaceOverview(raw: unknown): GitWorkspaceOverview {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const workingRaw = Array.isArray(obj.workingFiles) ? obj.workingFiles : [];
  const commitsRaw = Array.isArray(obj.commits) ? obj.commits : [];
  let branchComparison: GitBranchComparison | null = null;
  if (obj.branchComparison && typeof obj.branchComparison === 'object') {
    const bc = obj.branchComparison as Record<string, unknown>;
    const baseBranch = typeof bc.baseBranch === 'string' ? bc.baseBranch : '';
    const bcFilesRaw = Array.isArray(bc.files) ? bc.files : [];
    if (baseBranch) {
      branchComparison = {
        baseBranch,
        commitCount: typeof bc.commitCount === 'number' && Number.isFinite(bc.commitCount) ? bc.commitCount : 0,
        files: bcFilesRaw
          .map(normalizeGitChangedFile)
          .filter((x): x is GitChangedFileItem => x !== null),
      };
    }
  }
  return {
    isGit: Boolean(obj.isGit),
    machine: typeof obj.machine === 'string' && obj.machine ? obj.machine : 'local',
    workspacePath: typeof obj.workspacePath === 'string' ? obj.workspacePath : '',
    repoRoot: typeof obj.repoRoot === 'string' && obj.repoRoot ? obj.repoRoot : null,
    branch: typeof obj.branch === 'string' && obj.branch ? obj.branch : null,
    headSha: typeof obj.headSha === 'string' && obj.headSha ? obj.headSha : null,
    upstream: typeof obj.upstream === 'string' && obj.upstream ? obj.upstream : null,
    ahead: typeof obj.ahead === 'number' && Number.isFinite(obj.ahead) ? obj.ahead : 0,
    behind: typeof obj.behind === 'number' && Number.isFinite(obj.behind) ? obj.behind : 0,
    workingFiles: workingRaw
      .map(normalizeGitChangedFile)
      .filter((x): x is GitChangedFileItem => x !== null),
    commits: commitsRaw
      .map(normalizeGitCommitSummary)
      .filter((x): x is GitCommitSummary => x !== null),
    branchComparison,
    fetchedAt: typeof obj.fetchedAt === 'number' && Number.isFinite(obj.fetchedAt) ? obj.fetchedAt : Date.now(),
  };
}

export function normalizeGitCommitDetail(raw: unknown, fallbackSha: string): GitCommitDetail {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const sha = typeof obj.sha === 'string' && obj.sha ? obj.sha : fallbackSha;
  const filesRaw = Array.isArray(obj.files) ? obj.files : [];
  return {
    sha,
    shortSha: typeof obj.shortSha === 'string' && obj.shortSha ? obj.shortSha : sha.slice(0, 7),
    subject: typeof obj.subject === 'string' ? obj.subject : '',
    body: typeof obj.body === 'string' ? obj.body : '',
    author: typeof obj.author === 'string' ? obj.author : '',
    timestampMs: typeof obj.timestampMs === 'number' && Number.isFinite(obj.timestampMs) ? obj.timestampMs : 0,
    files: filesRaw
      .map(normalizeGitChangedFile)
      .filter((x): x is GitChangedFileItem => x !== null),
  };
}

export function normalizeGitFileDiff(
  raw: unknown,
  fallbackMode: 'working' | 'commit' | 'branch',
  fallbackPath: string,
): GitFileDiffResponse {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawStatus = typeof obj.status === 'string' ? obj.status : 'modified';
  const status: GitChangeStatus = VALID_GIT_STATUSES.has(rawStatus as GitChangeStatus)
    ? (rawStatus as GitChangeStatus)
    : 'modified';
  const mode =
    obj.mode === 'commit' || obj.mode === 'branch' || obj.mode === 'working'
      ? obj.mode
      : fallbackMode;
  return {
    mode,
    path: typeof obj.path === 'string' && obj.path ? obj.path : fallbackPath,
    ...(typeof obj.sha === 'string' && obj.sha ? { sha: obj.sha } : {}),
    ...(typeof obj.baseBranch === 'string' && obj.baseBranch ? { baseBranch: obj.baseBranch } : {}),
    status,
    binary: Boolean(obj.binary),
    truncated: Boolean(obj.truncated),
    diff: typeof obj.diff === 'string' ? obj.diff : '',
    additions: typeof obj.additions === 'number' && Number.isFinite(obj.additions) ? obj.additions : 0,
    deletions: typeof obj.deletions === 'number' && Number.isFinite(obj.deletions) ? obj.deletions : 0,
  };
}

/**
 * Parses unified `git diff` output returned by `/api/ui/missions/:id/nodes/:nid/diff`
 * into structured `DiffFile[]` consumed by legacy callers.
 */
export function parseUnifiedDiffToFiles(resp: DaemonTurnDiffResponse): DiffFile[] {
  const statusByPath = new Map((resp.files ?? []).map((f) => [f.path, f.status]));
  const raw = resp.diff ?? '';
  if (!raw.trim()) return [];

  const fileBlocks = raw.split(/^diff --git /m).filter((b) => b.trim().length > 0);
  const result: DiffFile[] = [];

  for (const block of fileBlocks) {
    const rawLines = block.split('\n');
    const header = rawLines[0] ?? '';
    const match = /a\/(.+?)\s+b\/(.+)$/.exec(header);
    const path = match?.[2] ?? 'unknown';

    let oldLine = 0;
    let newLine = 0;
    let additions = 0;
    let deletions = 0;
    const lines: DiffLine[] = [];

    for (let i = 1; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (line === undefined) continue;
      if (
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('new file mode') ||
        line.startsWith('deleted file mode')
      ) {
        continue;
      }
      if (line.startsWith('@@')) {
        const hunk = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (hunk?.[1] && hunk[2]) {
          oldLine = Number.parseInt(hunk[1], 10);
          newLine = Number.parseInt(hunk[2], 10);
        }
        lines.push({ lineNumOld: null, lineNumNew: null, type: 'hunk', content: line });
        continue;
      }
      if (line.startsWith('+')) {
        additions += 1;
        lines.push({
          lineNumOld: null,
          lineNumNew: newLine++,
          type: 'add',
          content: line.slice(1),
        });
      } else if (line.startsWith('-')) {
        deletions += 1;
        lines.push({
          lineNumOld: oldLine++,
          lineNumNew: null,
          type: 'del',
          content: line.slice(1),
        });
      } else if (line.startsWith(' ')) {
        lines.push({
          lineNumOld: oldLine++,
          lineNumNew: newLine++,
          type: 'context',
          content: line.slice(1),
        });
      }
    }

    const st = statusByPath.get(path) ?? 'M';
    const fileStatus: DiffFile['fileStatus'] =
      st === '?' || st === '??' ? 'untracked' : st === 'A' ? 'added' : 'modified';

    result.push({
      path,
      language: inferLang(path),
      fileStatus,
      additions,
      deletions,
      summary: `${st === 'D' ? tr('删除文件') : fileStatus === 'added' || fileStatus === 'untracked' ? tr('新增文件') : tr('修改文件')} (+${additions} / -${deletions})`,
      lines,
    });
  }

  return result;
}

export function mapHcStatusToNodeStatus(
  hcStatus: string | null,
  reconcileState: ReconcileState,
): NodeStatus {
  if (reconcileState === 'stopped' || reconcileState === 'missing' || reconcileState === 'machine_offline') {
    return 'disconnected';
  }
  if (hcStatus === 'blocked') return 'blocked';
  if (hcStatus === 'working') return 'working';
  if (hcStatus === 'done') return 'done';
  return 'idle';
}

function mapEventKindToDeliveryType(kind: string): DeliveryType {
  if (kind.startsWith('kanban')) return 'kanban';
  if (kind.startsWith('reconcile')) return 'reconcile';
  if (kind === 'node.delegated') return 'delegate';
  if (kind === 'message.steer') return 'steer';
  if (kind === 'message.queued') return 'queued';
  if (
    kind === 'message.delivered' ||
    kind === 'message.unconfirmed' ||
    kind === 'inbox.created' ||
    kind === 'inbox.resolved' ||
    kind === 'scheduler.dispatcher_woken' ||
    kind === 'scheduler.node_handover'
  ) {
    return 'delivered';
  }
  return 'system';
}

function makePreviewText(raw: string, maxLen = 140): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatAuditSummary(
  kind: string,
  payload: Record<string, unknown>,
  targetNode?: string | null,
): string {
  const cardId = payload.cardId ? String(payload.cardId) : '';
  const title = payload.title ? String(payload.title) : '';
  const preview = payload.preview ? String(payload.preview) : '';
  const finalStatus = payload.finalStatus ? String(payload.finalStatus) : '';
  const target = targetNode || (payload.nodeId ? String(payload.nodeId) : '');
  switch (kind) {
    case 'message.delivered':
      return preview ? preview : tr('消息已送达');
    case 'message.unconfirmed':
      return preview ? tr('投递待确认：{0}', preview) : tr('消息已发送，待终端确认');
    case 'message.queued':
      if (preview) return preview;
      if (finalStatus === 'delivered') return tr('消息已送达');
      if (finalStatus === 'cancelled') return tr('排队消息已取消');
      return tr('消息已入队，等待投递');
    case 'message.steer':
      return preview ? preview : tr('已通过 Steer 立即注入');
    case 'message.cancelled':
      return tr('排队消息已取消');
    case 'message.delivery_error':
      return payload.error ? tr('消息投递失败：{0}', String(payload.error)) : tr('消息投递失败');
    case 'mission.created':
      return tr('创建了 Mission「{0}」', payload.name ? String(payload.name) : target || tr('未命名'));
    case 'mission.archived':
      return tr('已归档 Mission「{0}」', String(payload.name ?? target ?? ''));
    case 'mission.restored':
      return tr('已恢复 Mission「{0}」', String(payload.name ?? target ?? ''));
    case 'mission.updated': {
      const parts: string[] = [];
      if (payload.templateUpdated) parts.push(tr('模板'));
      if (payload.backgroundUpdated) parts.push(tr('背景'));
      if (payload.knowledgeUpdated) parts.push(tr('知识库'));
      if (payload.schedulerUpdated) parts.push(tr('自动调度'));
      if (payload.recoveryUpdated) parts.push(tr('恢复策略'));
      return parts.length > 0
        ? tr('更新了 Mission 配置（{0}）', parts.join(tr('、')))
        : tr('更新了 Mission 基本信息');
    }
    case 'shared.write': {
      const p = payload.path ? String(payload.path) : '';
      const bytes = typeof payload.bytes === 'number' ? formatByteSize(payload.bytes) : '';
      return tr('写入共享文件 {0}{1}', p, bytes ? ` (${bytes})` : '').trim();
    }
    case 'shared.stage': {
      const p = payload.path ? String(payload.path) : '';
      const machine = payload.machine ? String(payload.machine) : '';
      return tr('分发共享文件 {0}{1}', p, machine ? ` → ${machine}` : '').trim();
    }
    case 'scheduler.dispatcher_woken': {
      const readyIds = Array.isArray(payload.readyCardIds)
        ? payload.readyCardIds.map((id) => String(id))
        : [];
      return readyIds.length > 0
        ? tr('自动调度唤醒：待派发 {0}', readyIds.join(', '))
        : tr('自动调度唤醒调度器');
    }
    case 'scheduler.node_handover': {
      const completed = payload.completedCardId ? String(payload.completedCardId) : '';
      const downstream = Array.isArray(payload.downstreamCardIds)
        ? payload.downstreamCardIds.map((id) => String(id))
        : [];
      return tr('自动交接：{0}{1}', completed, downstream.length > 0 ? ` → ${downstream.join(', ')}` : '').trim();
    }
    case 'kanban.upserted':
    case 'kanban.card_created':
    case 'kanban.card_updated':
      return tr('{0}看板卡片 {1}{2}{3}', kind === 'kanban.card_created' ? tr('新建') : tr('更新'), cardId, title ? `「${title}」` : '', payload.status ? ` → ${String(payload.status)}` : '');
    case 'kanban.card_deleted':
      return tr('删除看板卡片 {0}{1}', cardId, title ? `「${title}」` : '').trim();
    case 'kanban.schema_updated':
      return tr('更新了看板字段结构');
    case 'node.auto_recovered': {
      const reasonText =
        payload.reason === 'shell_fallback'
          ? tr('终端回退至裸 Shell')
          : payload.reason === 'terminal_finished'
            ? tr('终端已退出')
            : tr('终端丢失');
      const actionText =
        payload.action === 'resume' && payload.sessionId
          ? tr('已恢复会话 {0}', String(payload.sessionId))
          : tr('已重新拉起 Agent');
      return tr('检测到{0}，{1}', reasonText, actionText);
    }
    case 'inbox.created': {
      const inboxKind = typeof payload.inboxKind === 'string' ? payload.inboxKind : 'need_human';
      if (inboxKind === 'machine_offline') return title ? tr('机器离线：{0}', title) : tr('机器离线告警');
      if (inboxKind === 'blocked_dialog') return title ? tr('等待确认：{0}', title) : tr('节点等待确认');
      if (inboxKind === 'drift') return title ? tr('状态漂移：{0}', title) : tr('节点状态漂移');
      if (inboxKind === 'error') {
        if (/\bfinished\b/i.test(title)) return title ? tr('终端已结束：{0}', title) : tr('终端已结束');
        return title ? tr('异常告警：{0}', title) : tr('节点异常告警');
      }
      return title ? tr('待拍板：{0}', title) : tr('新增待确认事项');
    }
    case 'inbox.resolved':
      if (payload.silent) {
        return tr('已将 Inbox 事项标为已读');
      }
      return payload.reply ? tr('已拍板：{0}', String(payload.reply)) : tr('已处理待确认事项');
    case 'inbox.resolved_all':
      return tr('已一键标为已读（{0} 条）', Number(payload.updatedCount ?? 0));
    case 'inbox.deleted':
      return title ? tr('删除了 Inbox 事项：{0}', title) : tr('删除了 Inbox 事项');
    case 'inbox.cleared':
      return tr('清空了 {0} Inbox（{1} 条）', payload.scope === 'all' ? tr('全部') : tr('已处理'), Number(payload.deletedCount ?? 0));
    case 'reconcile.applied': {
      const count = Array.isArray(payload.applied)
        ? payload.applied.length
        : Number(payload.appliedCount ?? 0);
      return count > 0
        ? tr('对齐拓扑（更新 {0} 个节点）', count)
        : tr('拓扑已对齐，无漂移');
    }
    case 'agents_md.updated':
      return tr('更新了 Mission AGENTS.md');
    case 'node.added': {
      const machine = payload.machine ? String(payload.machine) : '';
      const kindLabel = payload.agent ? String(payload.agent) : tr('纯终端');
      return tr('添加节点 {0}{1}', target, machine ? ` (${machine} · ${kindLabel})` : '').trim();
    }
    case 'node.adopted': {
      const addr = payload.address ? String(payload.address) : '';
      const space = payload.space ? String(payload.space) : '';
      return tr('接入已有终端 {0}{1}', target, addr ? ` (${addr}${space ? ` · ${space}` : ''})` : '').trim();
    }
    case 'node.archived':
      return tr('归档节点 {0}{1}', target, title ? `「${title}」` : '').trim();
    case 'archive.restored':
      return tr('从归档恢复节点 {0}{1}', target, title ? `「${title}」` : '').trim();
    case 'terminal.read':
      return tr('读取终端 {0} 最近 {1} 行输出', target, payload.lines ?? 80).trim();
    case 'node.delegated':
      return tr('派生子智能体 {0}', target).trim();
    case 'node.updated':
      return tr('更新节点 {0} 配置', target).trim();
    case 'node.removed':
      return tr('删除节点 {0}{1}', target, payload.killTerminal ? tr('（已终止终端）') : '').trim();
    case 'node.resumed':
      return `${payload.action === 'spawn' ? tr('重启节点') : tr('恢复节点')} ${target}${payload.address ? ` (${String(payload.address)})` : ''}`.trim();
    case 'node.interrupted':
      return tr('检测到节点 {0} 瞬态中断（已标记待恢复）', target).trim();
    case 'recovery.auto_resume_triggered':
      return tr('断网/休眠恢复已触发（{0}）', String(payload.trigger ?? 'recovery'));
    case 'subscription.created':
      return tr('创建了事件订阅{0}', target ? `（${target}）` : '');
    default:
      return `${kind}${cardId ? ` (${cardId})` : ''}${title ? `: ${title}` : ''}`;
  }
}

function normalizeRequirement(state: KanbanCard['requirement']): KanbanCard['requirement'] {
  if (!state || typeof state.revision !== 'string' || !state.revision.trim()) return;
  const { review, claim, proposers } = state;
  if ([state.reviewer, state.reason, state.request, state.inboxId, state.answer,
    review?.scope, review?.acceptance, review?.question].some(
    (value) => value != null && typeof value !== 'string'
  )) return;
  if (claim != null && (typeof claim.id !== 'string' || typeof claim.targetNode !== 'string')) return;
  if (proposers != null && !Array.isArray(proposers)) return;
  if (review != null && (typeof review.verdict !== 'string' || typeof review.evidence !== 'string')) return;
  return { ...state, approved: state.approved === true };
}

export function mapDaemonSnapshotToMission(
  snap: RawDaemonSnapshot,
  existing?: Mission,
): Mission {
  const rawNodes = snap.nodes ?? [];
  const rawInbox = snap.inbox ?? [];
  const rawMessages = snap.messages ?? [];
  const rawEvents = snap.events ?? [];
  const rawKanbanFields = snap.kanban?.schema?.fields ?? [];
  const rawKanbanCards = snap.kanban?.cards ?? [];

  const existingNodesById = new Map((existing?.nodes ?? []).map((n) => [n.id, n]));
  const pendingRequests = new Set(
    rawInbox
      .filter((i) => i.status === 'open' && !i.autoResolved && i.kind === 'need_human')
      .map((i) => i.nodeId),
  );

  const validTs = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

  const nodeLastActiveMap = new Map<string, number>();
  const bumpNodeTs = (nodeId: string | null | undefined, ts: number) => {
    if (!nodeId || ts <= 0) return;
    const cur = nodeLastActiveMap.get(nodeId) ?? 0;
    if (ts > cur) nodeLastActiveMap.set(nodeId, ts);
  };

  let missionLastActiveAt = Math.max(
    validTs(existing?.lastActiveAt),
    validTs(snap.mission.updatedAt),
    validTs(snap.mission.createdAt),
  );
  const bumpMissionTs = (ts: number) => {
    if (ts > missionLastActiveAt) missionLastActiveAt = ts;
  };

  for (const ev of rawEvents) {
    const ts = validTs(ev.ts);
    bumpMissionTs(ts);
    bumpNodeTs(ev.actorNode, ts);
    bumpNodeTs(ev.targetNode, ts);
  }
  for (const m of rawMessages) {
    const ts = validTs(m.createdAt);
    bumpMissionTs(ts);
    bumpNodeTs(m.fromNode, ts);
    bumpNodeTs(m.toNode, ts);
  }
  for (const it of rawInbox) {
    const ts = validTs(it.createdAt);
    bumpMissionTs(ts);
    bumpNodeTs(it.nodeId, ts);
  }
  for (const c of rawKanbanCards) {
    const parsed = typeof c.updated_at === 'string' ? Date.parse(c.updated_at) : 0;
    const ts = validTs(parsed);
    bumpMissionTs(ts);
    bumpNodeTs(c.assignee_node, ts);
  }

  const queuedByNode = new Map<string, QueuedMessage[]>();
  // The audit feed is newest first. Show pending instructions in delivery order.
  for (const m of [...rawMessages].sort((a, b) => a.createdAt - b.createdAt)) {
    if (m.status === 'pending' || m.status === 'queued' || m.status === 'delivering') {
      const list = queuedByNode.get(m.toNode) ?? [];
      list.push({
        id: m.id,
        status: m.status,
        from: m.fromNode,
        text: m.body,
        timestamp: fmtClock(m.createdAt),
        expectsReply: m.expectsReply,
        source: m.kind === 'review' ? 'diff_comment' : m.fromNode.startsWith('user:') ? 'terminal' : 'agent',
      });
      queuedByNode.set(m.toNode, list);
    }
  }

  const nowMs = Date.now();
  const nodes: MuhoNode[] = rawNodes.map((n) => {
    const prev = existingNodesById.get(n.id);
    const status = mapHcStatusToNodeStatus(n.hc_status, n.reconcile_state);
    let lastActiveAt = Math.max(
      validTs(prev?.lastActiveAt),
      nodeLastActiveMap.get(n.id) ?? 0,
    );
    if (prev && prev.status !== status) {
      lastActiveAt = Math.max(lastActiveAt, nowMs);
    }
    if (lastActiveAt > 0) bumpMissionTs(lastActiveAt);

    const hasCompletionField = 'completion_id' in n;
    const state = n.session_binding_state;
    const sessionBindingState = state === 'confirmed' || state === 'pending_new' ||
      state === 'conflict' || state === 'child_view' || state === 'invalid_child' ? state : null;
    const bindingVersion = typeof n.binding_version === 'number' &&
      Number.isSafeInteger(n.binding_version) && n.binding_version >= 0 ? n.binding_version : undefined;
    // Only legacy Servers need the YAML fallback. A cleared runtime ID is authoritative.
    const legacy = !('binding_version' in n || 'session_binding_state' in n);
    const runtimeId = n.session_id ?? (legacy ? n.agent?.session_id : null);
    const sessionId = state === 'pending_new' || !runtimeId ? 'pending' : runtimeId;
    return {
      id: n.id,
      ...(n.name?.trim() ? { name: n.name.trim() } : {}),
      description: n.description || n.agent?.role || 'Managed hc node',
      parent: n.parent,
      hc: {
        machine: n.hc.machine,
        space: n.hc.space,
        tag: n.hc.tag,
        paneId: n.hc.address,
      },
      workspace: {
        path: n.workspace.path,
        effectivePath: n.workspace.effective_path,
        isolation: n.workspace.isolation,
        inheritFrom: n.workspace.inherit_from ?? undefined,
        description: n.description || '',
      },
      agent: n.agent
        ? {
            client: n.agent.client,
            sessionId,
            role: n.agent.role,
            config: n.agent.config,
          }
        : null,
      sessionBindingState,
      bindingVersion,
      runningApp: n.running_app ?? null,
      harnessVersion: n.harness_version ?? null,
      installedHarnessVersion: n.installed_harness_version ?? null,
      latestHarnessVersion: n.latest_harness_version ?? null,
      harnessVersionStale: Boolean(n.harness_version_stale),
      agentLost: Boolean(n.agent_lost),
      idleReleasedAt: n.idle_released_at ?? null,
      agentLostReason: n.agent_lost_reason ?? null,
      nodeRole: n.node_role ?? 'normal',
      lifecycle: n.lifecycle ?? 'normal',
      ownership: n.ownership ?? 'managed',
      permissions: n.permissions ?? { spawn_machines: 'self' },
      interruptReason: n.interrupt_reason ?? null,
      autoResumeAttempts: n.auto_resume_attempts ?? 0,
      status,
      lastTurn: typeof n.last_turn === 'number' ? n.last_turn : prev?.lastTurn,
      completionId: hasCompletionField ? (n.completion_id ?? null) : (prev?.completionId ?? null),
      seenCompletionId: hasCompletionField
        ? (n.seen_completion_id ?? null)
        : (prev?.seenCompletionId ?? null),
      completionPending: hasCompletionField ? Boolean(n.completion_pending) : false,
      statusVersion: typeof n.status_version === 'number' ? n.status_version : prev?.statusVersion,
      daemonInstanceId: snap.daemon_instance_id ?? prev?.daemonInstanceId ?? null,
      legacyCompletionMode: !hasCompletionField,
      hasPendingRequest: pendingRequests.has(n.id),
      statusReason: n.hc_status_detail?.msg ?? prev?.statusReason,
      ...(lastActiveAt > 0 ? { lastActiveAt } : {}),
      reconcileState: n.reconcile_state,
      queuedMessages: queuedByNode.get(n.id) ?? [],
      deliveryHold: typeof n.delivery_hold === 'string' ? n.delivery_hold : null,
      terminalLines: prev?.terminalLines ?? [],
      sessionMirror: prev?.agent?.sessionId === sessionId && prev.bindingVersion === bindingVersion
        ? prev.sessionMirror : [],
      diffs: prev?.diffs,
    };
  });

  const kanbanFields: KanbanField[] = rawKanbanFields.map((f) => ({
    key: f.name,
    label: f.name,
    options: f.values,
  }));

  const kanbanCards: KanbanCard[] = rawKanbanCards.map((c) => {
    const rawFields = c.fields ?? {};
    const fieldSummary =
      typeof rawFields.summary === 'string' && rawFields.summary.trim().length > 0
        ? rawFields.summary
        : '';
    const artifacts = c.artifacts ?? [];
    return {
      id: c.id,
      title: c.title,
      status: (['backlog', 'todo', 'running', 'review', 'done'].includes(c.status)
        ? c.status
        : 'todo') as KanbanStatus,
      priority: c.priority,
      assigneeNodeId: c.assignee_node,
      summary:
        fieldSummary || (artifacts.length > 0 ? `Artifacts: ${artifacts.join(', ')}` : ''),
      complexity: c.complexity ?? null,
      tMachine: c.t_machine ?? null,
      tWorkspace: c.t_workspace ?? null,
      dependsOn: c.depends_on ?? [],
      acceptanceType: c.acceptance_type ?? 'dispatcher_quick',
      acceptanceCriteria: c.acceptance_criteria ?? null,
      lifecycle: c.lifecycle ?? 'ephemeral',
      requirement: normalizeRequirement(c.requirement),
      reworkCount: c.rework_count ?? 0,
      updatedAt: fmtClock(Date.parse(c.updated_at) || Date.now()),
      version: c.version,
      customValues: Object.fromEntries(
        Object.entries(rawFields)
          .filter(([k]) => k !== 'summary')
          .map(([k, v]) => [k, String(v ?? '')]),
      ),
    };
  });

  const nodeMachineById = new Map(rawNodes.map((n) => [n.id, n.hc.machine]));
  const inboxItems: InboxItem[] = rawInbox.map((it) => {
    const targetNodeId = it.nodeId ?? rawNodes[0]?.id ?? 'mission';
    const offlineMachine = it.kind === 'machine_offline' ? nodeMachineById.get(targetNodeId) : undefined;
    const normalizedKind: InboxItem['kind'] =
      it.kind === 'machine_offline' ||
      it.kind === 'drift' ||
      it.kind === 'blocked_dialog' ||
      it.kind === 'error'
        ? it.kind
        : 'need_human';
    const options = it.options ?? [];
    return {
      id: it.id,
      nodeId: targetNodeId,
      kind: normalizedKind,
      title: it.title ?? '',
      summary: it.summary || it.question || '',
      detail: it.question && it.question !== it.summary ? it.question : '',
      severity: it.kind === 'blocked_dialog' || it.kind === 'machine_offline' ? 'urgent' : 'confirm',
      timestamp: fmtClock(it.createdAt),
      resolved: it.status === 'resolved',
      autoResolved: Boolean(it.autoResolved),
      resolvedNote: it.resolutionText ?? undefined,
      quickActions:
        it.kind === 'machine_offline'
          ? [
              {
                id: 'reconcile-offline',
                label: tr('重新检测并 Reconcile'),
                primary: true,
                replyText: '',
                machineLoginTarget: offlineMachine ?? targetNodeId,
              },
            ]
          : options.length > 0
            ? options.map((opt, idx) => ({
                id: `opt-${idx}`,
                label: opt,
                primary: idx === 0,
                replyText: opt,
              }))
            : it.kind === 'error'
              ? []
              : [
                  {
                    id: 'approve',
                    label: tr('确认继续'),
                    primary: true,
                    replyText: '已确认，请继续执行。',
                  },
                ],
    };
  });

  const messageById = new Map(rawMessages.map((m) => [m.id, m]));

  const auditEvents: AuditEvent[] = rawEvents.map((ev) => {
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(ev.payloadJson);
      payload =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : parsed == null
            ? {}
            : { value: parsed };
    } catch {
      payload = { raw: ev.payloadJson };
    }

    const enrichedPayload: Record<string, unknown> = { ...payload };
    const linkedIds: string[] = [];
    if (typeof payload.messageId === 'string' && payload.messageId) {
      linkedIds.push(payload.messageId);
    }
    if (Array.isArray(payload.messageIds)) {
      for (const rawId of payload.messageIds) {
        if (typeof rawId === 'string' && rawId && !linkedIds.includes(rawId)) {
          linkedIds.push(rawId);
        }
      }
    }

    const linkedMessages = linkedIds
      .map((id) => messageById.get(id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m));

    const singleLinked = linkedMessages.length === 1 ? linkedMessages[0] : undefined;
    if (linkedMessages.length > 0) {
      if (!enrichedPayload.preview) {
        const joinedBody = singleLinked
          ? singleLinked.body
          : linkedMessages.map((m) => m.body).join(' · ');
        enrichedPayload.preview = makePreviewText(joinedBody);
      }
      if (singleLinked) {
        if (!enrichedPayload.fullBody) {
          enrichedPayload.fullBody = singleLinked.body;
        }
        if (!enrichedPayload.finalStatus) {
          enrichedPayload.finalStatus = singleLinked.status;
        }
        if (!enrichedPayload.deliveryMode) {
          enrichedPayload.deliveryMode = singleLinked.deliveryMode;
        }
      } else if (!enrichedPayload.fullBody) {
        enrichedPayload.fullBody = linkedMessages
          .map((m) => `[${m.fromNode}] ${m.body}`)
          .join('\n\n');
      }
    }

    // Resolve actual sender for system:delivery events so UI shows "fromNode → toNode"
    let resolvedFrom = ev.actorNode;
    if (ev.actorNode === 'system:delivery') {
      const fromCandidates = Array.isArray(payload.fromNodes)
        ? payload.fromNodes.map((v) => String(v)).filter(Boolean)
        : Array.from(new Set(linkedMessages.map((m) => m.fromNode).filter(Boolean)));
      if (fromCandidates.length === 1 && fromCandidates[0]) {
        resolvedFrom = fromCandidates[0];
        enrichedPayload.deliveredBy = 'system:delivery';
      } else if (fromCandidates.length > 1) {
        resolvedFrom = fromCandidates.slice(0, 2).join(', ');
        enrichedPayload.deliveredBy = 'system:delivery';
      }
    }

    return {
      id: ev.id,
      ts: ev.ts,
      timestamp: fmtClock(ev.ts),
      from: resolvedFrom,
      to: ev.targetNode ?? snap.mission.id,
      deliveryType: mapEventKindToDeliveryType(ev.kind),
      summary: formatAuditSummary(ev.kind, enrichedPayload, ev.targetNode),
      payload: enrichedPayload,
      hcTrace: {
        machine: 'hub',
        pane: ev.targetNode ?? resolvedFrom,
        statusAtSend: ev.kind,
        action: ev.kind,
      },
      relatedNodeId: ev.targetNode ?? resolvedFrom,
    };
  });

  return {
    daemonInstanceId: snap.daemon_instance_id ?? existing?.daemonInstanceId ?? null,
    id: snap.mission.id,
    name: snap.mission.name,
    template: normalizeMissionTemplate(snap.mission.template),
    status: snap.mission.status === 'paused' ? 'paused' : 'active',
    overleaf: snap.mission.overleaf ?? null,
    background: snap.mission.background,
    agentsMd: snap.agentsMd,
    knowledge: snap.mission.knowledge ?? [],
    scheduler: snap.mission.scheduler ?? {
      enabled: false,
      dispatcher_node: 'dispatcher',
      max_concurrent_nodes: 3,
      max_rework_rounds: 2,
    },
    recovery: snap.mission.recovery ?? {
      auto_resume: false,
      max_attempts: 3,
    },
    schedulerStatus: snap.schedulerStatus
      ? {
          dispatcherExists: snap.schedulerStatus.dispatcherExists,
          dispatcherStatus: snap.schedulerStatus.dispatcherStatus,
          activeExecutionNodes: snap.schedulerStatus.activeExecutionNodes,
          activeCount: snap.schedulerStatus.activeCount,
          availableSlots: snap.schedulerStatus.availableSlots,
          readyTodoCount: (snap.schedulerStatus.readyTodoCards ?? []).length,
          blockedByDepsCount: (snap.schedulerStatus.blockedByDepsCards ?? []).length,
        }
      : undefined,
    nodes,
    kanbanFields,
    kanbanCards,
    auditEvents,
    inboxItems,
    createdAt: new Date(snap.mission.createdAt).toLocaleDateString(getLocale()),
    ...(missionLastActiveAt > 0 ? { lastActiveAt: missionLastActiveAt } : {}),
  };
}

async function daemonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { kind?: string; message?: string; hint?: string };
  };
  if (!res.ok) {
    const err = new Error(data.error?.message ?? `HTTP ${res.status}`) as Error & {
      kind?: string;
      status?: number;
      hint?: string;
    };
    err.kind = data.error?.kind;
    err.status = res.status;
    err.hint = data.error?.hint;
    throw err;
  }
  return data;
}

export function buildWebSocketUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

export interface OpenVikingSettings {
  revision: string;
  enabled: boolean;
  endpoint: string;
  mode: 'personal';
  capture: boolean;
  recall: boolean;
  filter: boolean;
  apiKey?: string;
}

export type MemoryHost = 'codex' | 'claude' | 'opencode' | 'agy' | 'kimi' | 'pi' | 'mcode';
type PluginState = 'enabled' | 'disabled' | 'installed' | 'missing' | 'unknown' | 'unavailable';
export interface MemoryMachine {
  machine: string;
  hasCli: boolean;
  hasNode: boolean;
  hasServer: boolean;
  hasUv: boolean;
  version: string | null;
  online: boolean | null;
  endpoint: string | null;
  plugins: Partial<Record<MemoryHost, PluginState>>;
}

export type MemoryToolRequest =
  | { action: 'inspect'; machine: string }
  | { action: 'install'; machine: string; target: MemoryHost | 'cli' | 'server'; includeCli?: boolean; withDependencies?: boolean }
  | { action: 'cloud'; machine: string; apiKey: string }
  | { action: 'connect'; machine: string; endpoint: string; apiKey: string };

export interface OpenVikingStatus extends Omit<OpenVikingSettings, 'apiKey'> {
  invalid: boolean;
  needsReview: boolean;
  hasKey: boolean;
  pending: number;
  lastSync: number | null;
  syncError: string | null;
  recallError: boolean;
}

const memoryPath = '/api/ui/superagent/openviking';

export interface MissionSync {
  cursor: string;
  snapshots: RawDaemonSnapshot[];
}

export const daemonApi = {
  openVikingTools(request: MemoryToolRequest) {
    return daemonFetch<MemoryMachine>(memoryPath + '/tools', {
      method: 'POST', body: JSON.stringify(request),
    });
  },
  readMissionNotes(id: string) {
    return daemonFetch<{text: string; sha256: string}>(
      `/api/ui/missions/${encodeURIComponent(id)}/shared/file?path=MEMORY.md`,
    );
  },
  saveMissionNotes(id: string, content: string, sha256: string | null) {
    return daemonFetch<{sha256: string}>(`/api/ui/missions/${encodeURIComponent(id)}/shared/file`, {
      method: 'PUT',
      body: JSON.stringify({
        path: 'MEMORY.md', content, mode: sha256 ? 'overwrite' : 'create_only',
        ...(sha256 ? {sha256} : {}),
      }),
    });
  },
  getOpenViking() {
    return daemonFetch<OpenVikingStatus>(memoryPath);
  },
  saveOpenViking(settings: OpenVikingSettings) {
    return daemonFetch<OpenVikingStatus>(memoryPath, { method: 'PUT', body: JSON.stringify(settings) });
  },
  testOpenViking(settings: OpenVikingSettings) {
    return daemonFetch<{ version: string }>(memoryPath + '/test', {
      method: 'POST', body: JSON.stringify(settings),
    });
  },
  /** Exchanges a one-time `?bootstrap=<code>` parameter for an HttpOnly SameSite=Strict Cookie. */
  async exchangeBootstrap(code: string): Promise<boolean> {
    try {
      await daemonFetch<{ ok: boolean }>(`/api/auth/bootstrap?code=${encodeURIComponent(code)}`, {
        method: 'POST',
      });
      return true;
    } catch {
      return false;
    }
  },

  checkHealth(): Promise<DaemonHealthResult> {
    return daemonFetch<DaemonHealthResult>('/api/ui/health');
  },

  getActivity24h(missionId?: string | null): Promise<Activity24hSummary> {
    const query = missionId ? `?mission=${encodeURIComponent(missionId)}` : '';
    return daemonFetch<Activity24hSummary>(`/api/ui/activity/24h${query}`);
  },

  getSystemInfo(): Promise<SystemInfoResult> {
    return daemonFetch<SystemInfoResult>('/api/ui/system/info');
  },

  getServerIdentity(): Promise<{
    ok: boolean;
    identity: ServerIdentityInfo;
    headless: boolean;
    publicUrl: string | null;
  }> {
    return daemonFetch('/api/ui/server/identity');
  },

  listServerTokens(): Promise<{ ok: boolean; tokens: ServerClientTokenItem[] }> {
    return daemonFetch('/api/ui/server/tokens');
  },

  createServerToken(params: {
    name: string;
    client_machine_id?: string | null;
  }): Promise<{
    ok: boolean;
    token_id: string;
    client_token: string;
    token: ServerClientTokenItem;
    identity: ServerIdentityInfo;
  }> {
    return daemonFetch('/api/ui/server/tokens', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  revokeServerToken(tokenId: string): Promise<{ ok: boolean; token_id: string; revoked: boolean }> {
    return daemonFetch(`/api/ui/server/tokens/${encodeURIComponent(tokenId)}`, {
      method: 'DELETE',
    });
  },

  createServerPairing(params?: {
    public_url?: string;
    tls_sha256?: string;
    ttl_sec?: number;
  }): Promise<ServerPairingResult> {
    return daemonFetch('/api/ui/server/pair', {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    });
  },

  restartDaemon(reason?: string): Promise<DaemonRestartResult> {
    return daemonFetch<DaemonRestartResult>('/api/ui/system/daemon/restart', {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },

  checkHcUpdates(force = false): Promise<HcUpdateCheckResult> {
    return daemonFetch<HcUpdateCheckResult>(
      `/api/ui/system/hc/check${force ? '?force=true' : ''}`,
    );
  },

  updateHcLocal(options?: {
    version?: string;
    syncRemotes?: boolean;
  }): Promise<HcUpdateApplyResult> {
    return daemonFetch<HcUpdateApplyResult>('/api/ui/system/hc/update', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  restartHcLocal(): Promise<{ ok: boolean; version: string | null }> {
    return daemonFetch<{ ok: boolean; version: string | null }>('/api/ui/system/hc/restart', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  checkHarnessUpdates(force = false): Promise<HarnessUpdateCheckResult> {
    return daemonFetch<HarnessUpdateCheckResult>(
      `/api/ui/system/harnesses/check${force ? '?force=true' : ''}`,
    );
  },

  updateLocalHarness(client: HarnessClient): Promise<HarnessUpdateApplyResult> {
    return daemonFetch<HarnessUpdateApplyResult>(
      `/api/ui/system/harnesses/${encodeURIComponent(client)}/update`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    );
  },

  refreshStaleHarnessNodes(
    client: HarnessClient,
    options?: {
      includeWorking?: boolean;
      nodes?: Array<{ kind: 'node' | 'superagent'; missionId?: string | null; nodeId: string }>;
    },
  ): Promise<HarnessRefreshNodesResult> {
    return daemonFetch<HarnessRefreshNodesResult>(
      `/api/ui/system/harnesses/${encodeURIComponent(client)}/refresh-nodes`,
      {
        method: 'POST',
        body: JSON.stringify(options ?? {}),
      },
    );
  },

  getMuhoUpdateStatus(): Promise<MuhoUpdateStatus> {
    return daemonFetch<MuhoUpdateStatus>('/api/ui/system/update/status');
  },

  checkMuhoUpdate(force = true): Promise<MuhoUpdateStatus> {
    return daemonFetch<MuhoUpdateStatus>('/api/ui/system/update/check', {
      method: 'POST',
      body: JSON.stringify({ force }),
    });
  },

  updateMuhoUpdateConfig(patch: {
    autoCheck?: boolean;
    channel?: 'stable' | 'prerelease';
    skippedVersion?: string | null;
  }): Promise<MuhoUpdateStatus> {
    return daemonFetch<MuhoUpdateStatus>('/api/ui/system/update/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  applyMuhoUpdate(version?: string): Promise<MuhoUpdateStatus> {
    return daemonFetch<MuhoUpdateStatus>('/api/ui/system/update/apply', {
      method: 'POST',
      body: JSON.stringify(version ? { version } : {}),
    });
  },

  getNotificationSettings(): Promise<NotificationStatusResult> {
    return daemonFetch<NotificationStatusResult>('/api/ui/system/notifications');
  },

  updateNotificationSettings(patch: {
    enabled?: boolean;
    sound?: string;
    events?: Partial<NotificationConfig['events']>;
  }): Promise<NotificationStatusResult> {
    return daemonFetch<NotificationStatusResult>('/api/ui/system/notifications', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  sendTestNotification(): Promise<{
    delivered: boolean;
    skippedReason?: string;
    error?: string;
    status: NotificationStatusResult;
  }> {
    return daemonFetch('/api/ui/system/notifications/test', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  writeClipboard(text: string): Promise<{ ok: boolean; bytes: number }> {
    return daemonFetch<{ ok: boolean; bytes: number }>('/api/ui/clipboard', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  },

  openExternalTarget(params: {
    target: string;
    fallbackTarget?: string;
    cwd?: string;
    machine?: string;
  }): Promise<{
    ok: boolean;
    kind: 'url' | 'path';
    opened: string;
    line?: number;
    column?: number;
  }> {
    return daemonFetch('/api/ui/open', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  listDirs(
    machine: string,
    path?: string,
    showHidden = false,
  ): Promise<DirectoryListingResult> {
    const qs = new URLSearchParams({ machine: machine || 'local' });
    if (path) qs.set('path', path);
    if (showHidden) qs.set('hidden', 'true');
    return daemonFetch<DirectoryListingResult>(`/api/ui/fs/dirs?${qs.toString()}`);
  },

  createDir(machine: string, parent: string, name: string): Promise<{ machine: string; path: string }> {
    return daemonFetch('/api/ui/fs/dirs', {
      method: 'POST',
      body: JSON.stringify({ machine, parent, name }),
    });
  },

  async fetchFsImageBlob(path: string, machine = 'local'): Promise<Blob | null> {
    const qs = new URLSearchParams({ machine: machine || 'local', path });
    const res = await fetch(`/api/ui/fs/image?${qs.toString()}`, {
      credentials: 'include',
    });
    if (!res.ok) return null;
    return res.blob();
  },

  async listMissionFiles(
    missionId: string,
    scope: MissionFileScope,
    path = '',
    options?: { showHidden?: boolean; signal?: AbortSignal },
  ): Promise<MissionFileListResponse> {
    const qs = new URLSearchParams({ scope });
    if (path) qs.set('path', path);
    if (options?.showHidden) qs.set('hidden', '1');
    const raw = await daemonFetch<unknown>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/files/list?${qs.toString()}`,
      { signal: options?.signal, cache: 'no-store' },
    );
    return normalizeMissionFileList(raw, scope, path);
  },

  async readMissionFile(
    missionId: string,
    scope: MissionFileScope,
    path: string,
    options?: { signal?: AbortSignal; externalPath?: string },
  ): Promise<MissionFileReadResponse> {
    const res = await this.readMissionFileWithEtag(missionId, scope, path, options);
    if (res.notModified) {
      throw new Error('Unexpected 304 response without If-None-Match');
    }
    return res.data;
  },

  async readMissionFileWithEtag(
    missionId: string,
    scope: MissionFileScope,
    path: string,
    options?: { signal?: AbortSignal; externalPath?: string; ifNoneMatch?: string },
  ): Promise<
    | { notModified: true; etag?: string }
    | { notModified: false; data: MissionFileReadResponse; etag?: string }
  > {
    const qs = new URLSearchParams({ scope });
    if (options?.externalPath) {
      qs.set('external_path', options.externalPath);
    } else {
      qs.set('path', path);
    }
    const headers: Record<string, string> = {};
    if (options?.ifNoneMatch) {
      headers['If-None-Match'] = options.ifNoneMatch;
    }
    const res = await fetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/files/read?${qs.toString()}`,
      {
        credentials: 'include',
        // FilesTab owns revalidation. Use only its explicit If-None-Match.
        cache: 'no-store',
        signal: options?.signal,
        headers,
      },
    );
    const etag = res.headers.get('etag') ?? undefined;
    if (res.status === 304) {
      return { notModified: true, etag: etag ?? options?.ifNoneMatch };
    }
    const raw = (await res.json().catch(() => ({}))) as {
      error?: { kind?: string; message?: string; hint?: string };
    };
    if (!res.ok) {
      const err = new Error(raw.error?.message ?? `HTTP ${res.status}`) as Error & {
        kind?: string;
        status?: number;
        hint?: string;
      };
      err.kind = raw.error?.kind;
      err.status = res.status;
      err.hint = raw.error?.hint;
      throw err;
    }
    return {
      notModified: false,
      data: normalizeMissionFileRead(raw, scope, options?.externalPath ?? path),
      etag,
    };
  },

  async writeMissionFile(
    missionId: string,
    scope: MissionFileScope,
    path: string,
    content: string,
    options?: { expectedMtimeMs?: number; force?: boolean; signal?: AbortSignal },
  ): Promise<MissionFileWriteResponse> {
    const res = await fetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/files/write`,
      {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        signal: options?.signal,
        body: JSON.stringify({
          scope,
          path,
          content,
          ...(typeof options?.expectedMtimeMs === 'number'
            ? { expectedMtimeMs: options.expectedMtimeMs }
            : {}),
          ...(options?.force ? { force: true } : {}),
        }),
      },
    );
    const raw = (await res.json().catch(() => ({}))) as {
      error?: { kind?: string; message?: string; mtimeMs?: number; size?: number };
    } & Partial<MissionFileWriteResponse>;
    if (!res.ok) {
      const err = new Error(raw.error?.message ?? `HTTP ${res.status}`) as Error & {
        kind?: string;
        status?: number;
        mtimeMs?: number;
        size?: number;
      };
      err.kind = raw.error?.kind;
      err.status = res.status;
      err.mtimeMs = raw.error?.mtimeMs;
      err.size = raw.error?.size;
      throw err;
    }
    const etag = res.headers.get('etag') ?? raw.etag ?? undefined;
    return {
      scope: (typeof raw.scope === 'string' ? raw.scope : scope) as MissionFileScope,
      machine: typeof raw.machine === 'string' ? raw.machine : 'local',
      path: typeof raw.path === 'string' ? raw.path : path,
      absPath: typeof raw.absPath === 'string' ? raw.absPath : path,
      name: typeof raw.name === 'string' ? raw.name : path.split('/').pop() ?? path,
      size: typeof raw.size === 'number' ? raw.size : content.length,
      mtimeMs: typeof raw.mtimeMs === 'number' ? raw.mtimeMs : Date.now(),
      lineCount: typeof raw.lineCount === 'number' ? raw.lineCount : content.split('\n').length,
      etag,
    };
  },

  async fetchMissionFileImageBlob(
    missionId: string,
    scope: MissionFileScope,
    path: string,
    signal?: AbortSignal,
    externalPath?: string,
  ): Promise<Blob | null> {
    const qs = new URLSearchParams({ scope });
    if (externalPath) {
      qs.set('external_path', externalPath);
    } else {
      qs.set('path', path);
    }
    const res = await fetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/files/raw-image?${qs.toString()}`,
      {
        credentials: 'include',
        // A path can be overwritten while the Server's max-age is still fresh.
        cache: 'no-store',
        signal,
      },
    );
    if (!res.ok) return null;
    return res.blob();
  },

  async readMissionFileRawHtml(
    missionId: string,
    scope: MissionFileScope,
    path: string,
    options?: { signal?: AbortSignal; externalPath?: string },
  ): Promise<{ html: string; name: string; size: number; absPath: string; machine: string }> {
    const qs = new URLSearchParams({ scope });
    if (options?.externalPath) {
      qs.set('external_path', options.externalPath);
    } else {
      qs.set('path', path);
    }
    return daemonFetch<{ html: string; name: string; size: number; absPath: string; machine: string }>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/files/raw-html?${qs.toString()}`,
      { signal: options?.signal },
    );
  },

  async readMissionExcalidraw(
    missionId: string,
    file: MissionFileReadResponse,
    signal?: AbortSignal,
  ): Promise<string> {
    const qs = new URLSearchParams({ scope: file.scope });
    if (file.isExternal) qs.set('external_path', file.absPath);
    else qs.set('path', file.path);
    const result = await daemonFetch<{ content: string; machine: string }>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/files/raw-excalidraw?${qs}`,
      { signal },
    );
    if (result?.machine !== file.machine || typeof result.content !== 'string') {
      throw new Error(tr('未收到对应机器的图纸，请刷新后重试'));
    }
    return result.content;
  },

  async downloadMissionFile(
    missionId: string,
    scope: MissionFileScope,
    path: string,
    options?: {
      externalPath?: string;
      fallbackName?: string;
      expectedSize?: number;
      machine?: string;
      signal?: AbortSignal;
      onProgress?: (progress: {
        loaded: number;
        total: number;
        percent: number | null;
        speedBps: number;
      }) => void;
      onChunk?: (
        chunk: Uint8Array,
        meta: { filename: string; loaded: number; total: number; done: boolean },
      ) => Promise<void> | void;
    },
  ): Promise<{ blob: Blob | null; filename: string; size: number }> {
    const CHUNK_SIZE = 1024 * 1024; // 1 MiB per Range request for smooth progress over SSH
    const qs = new URLSearchParams({ scope });
    if (options?.externalPath) {
      qs.set('external_path', options.externalPath);
    } else {
      qs.set('path', path);
    }
    const url = `/api/ui/missions/${encodeURIComponent(missionId)}/files/download?${qs.toString()}`;
    const fallbackName =
      options?.fallbackName || (options?.externalPath || path).split(/[\\/]/).pop() || 'download';

    const parseFilename = (res: Response, current: string): string => {
      const encodedHeader = res.headers.get('x-muho-filename');
      if (!encodedHeader) return current;
      try {
        const decoded = decodeURIComponent(encodedHeader).trim();
        return decoded || current;
      } catch {
        return current;
      }
    };

    const parseErrorAndThrow = async (res: Response): Promise<never> => {
      const raw = (await res.json().catch(() => ({}))) as {
        error?: { kind?: string; message?: string };
      };
      const err = new Error(raw.error?.message ?? `HTTP ${res.status}`) as Error & {
        kind?: string;
        status?: number;
      };
      err.kind = raw.error?.kind;
      err.status = res.status;
      throw err;
    };

    const startTime = Date.now();
    let filename = fallbackName;
    let total = typeof options?.expectedSize === 'number' && options.expectedSize > 0
      ? options.expectedSize
      : 0;
    let loaded = 0;
    const parts: BlobPart[] = [];

    const reportProgress = () => {
      const elapsedSec = (Date.now() - startTime) / 1000;
      const speedBps = elapsedSec > 0.05 ? Math.round(loaded / elapsedSec) : 0;
      const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null;
      options?.onProgress?.({ loaded, total, percent, speedBps });
    };

    const consumeFullResponse = async (res: Response) => {
      filename = parseFilename(res, filename);
      const headerTotal = Number.parseInt(
        res.headers.get('x-muho-total-size') ?? res.headers.get('content-length') ?? '',
        10,
      );
      if (Number.isFinite(headerTotal) && headerTotal >= 0) {
        total = headerTotal;
      }
      reportProgress();

      const reader = res.body?.getReader();
      if (!reader) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        loaded = bytes.byteLength;
        if (total === 0) total = loaded;
        if (options?.onChunk) {
          await options.onChunk(bytes, { filename, loaded, total, done: true });
        } else {
          parts.push(bytes);
        }
        reportProgress();
        return;
      }

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            loaded += value.byteLength;
            if (options?.onChunk) {
              await options.onChunk(value, { filename, loaded, total, done: false });
            } else {
              parts.push(value);
            }
            reportProgress();
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (total === 0) total = loaded;
      if (options?.onChunk) {
        await options.onChunk(new Uint8Array(0), { filename, loaded, total, done: true });
      }
      reportProgress();
    };

    const useChunkedRanges =
      (!options?.machine || options.machine === 'local') &&
      (options?.expectedSize ?? 0) > CHUNK_SIZE;

    if (useChunkedRanges) {
      reportProgress();
      let offset = 0;
      while (true) {
        const rangeEnd = total > 0 ? Math.min(offset + CHUNK_SIZE - 1, total - 1) : offset + CHUNK_SIZE - 1;
        const res = await fetch(url, {
          credentials: 'include',
          cache: 'no-store',
          signal: options?.signal,
          headers: { Range: `bytes=${offset}-${rangeEnd}` },
        });
        if (!res.ok) {
          await parseErrorAndThrow(res);
        }
        if (res.status !== 206) {
          // Server returned full 200 (e.g. older daemon without Range support); stream it cleanly
          await consumeFullResponse(res);
          break;
        }
        filename = parseFilename(res, filename);
        const contentRange = res.headers.get('content-range') ?? '';
        const totalMatch = /\/(\d+)$/.exec(contentRange);
        if (totalMatch && totalMatch[1]) {
          const parsedTotal = Number.parseInt(totalMatch[1], 10);
          if (Number.isFinite(parsedTotal) && parsedTotal >= 0) {
            total = parsedTotal;
          }
        }
        const chunk = new Uint8Array(await res.arrayBuffer());
        offset += chunk.byteLength;
        loaded = offset;
        const done = total > 0 ? loaded >= total : chunk.byteLength < CHUNK_SIZE;
        if (options?.onChunk) {
          await options.onChunk(chunk, { filename, loaded, total, done });
        } else if (chunk.byteLength > 0) {
          parts.push(chunk);
        }
        reportProgress();
        if (done || chunk.byteLength === 0) {
          if (!done && options?.onChunk) {
            await options.onChunk(new Uint8Array(0), { filename, loaded, total: loaded, done: true });
          }
          break;
        }
      }
    } else {
      const res = await fetch(url, {
        credentials: 'include',
        cache: 'no-store',
        signal: options?.signal,
      });
      if (!res.ok) {
        await parseErrorAndThrow(res);
      }
      await consumeFullResponse(res);
    }

    return {
      blob: options?.onChunk ? null : new Blob(parts, { type: 'application/octet-stream' }),
      filename,
      size: loaded,
    };
  },

  async fetchMissionGitOverview(
    missionId: string,
    scope: MissionFileScope,
    options?: { commits?: number; signal?: AbortSignal },
  ): Promise<GitWorkspaceOverview> {
    const qs = new URLSearchParams({ scope });
    if (options?.commits) qs.set('commits', String(options.commits));
    const raw = await daemonFetch<unknown>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/git/overview?${qs.toString()}`,
      { signal: options?.signal },
    );
    return normalizeGitWorkspaceOverview(raw);
  },

  async fetchMissionGitCommit(
    missionId: string,
    scope: MissionFileScope,
    sha: string,
    options?: { signal?: AbortSignal },
  ): Promise<GitCommitDetail> {
    const qs = new URLSearchParams({ scope, sha });
    const raw = await daemonFetch<unknown>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/git/commit?${qs.toString()}`,
      { signal: options?.signal },
    );
    return normalizeGitCommitDetail(raw, sha);
  },

  async fetchMissionGitDiff(
    missionId: string,
    scope: MissionFileScope,
    params: {
      mode: 'working' | 'commit' | 'branch';
      path: string;
      sha?: string;
      baseBranch?: string;
      signal?: AbortSignal;
    },
  ): Promise<GitFileDiffResponse> {
    const qs = new URLSearchParams({
      scope,
      mode: params.mode,
      path: params.path,
    });
    if (params.sha) qs.set('sha', params.sha);
    if (params.baseBranch) qs.set('base', params.baseBranch);
    const raw = await daemonFetch<unknown>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/git/diff?${qs.toString()}`,
      { signal: params.signal },
    );
    return normalizeGitFileDiff(raw, params.mode, params.path);
  },

  async uploadNodeAttachment(
    missionId: string,
    nodeId: string,
    machine: string,
    address: string,
    file: File,
    signal: AbortSignal,
  ): Promise<string> {
    const url = `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/attachments`;
    const saved = await daemonFetch<{ ok: boolean; machine: string; path: string; bytes: number }>(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Muho-Filename': encodeURIComponent(file.name),
          'X-Muho-Machine': encodeURIComponent(machine),
          'X-Muho-Address': encodeURIComponent(address),
        },
        body: file,
        signal,
      },
    );
    if (
      !saved?.ok || saved.machine !== machine || saved.bytes !== file.size ||
      typeof saved.path !== 'string' || !/^(?:\/|[A-Za-z]:[\\/])/.test(saved.path) ||
      /\p{Cc}/u.test(saved.path)
    ) {
      throw new Error(tr('执行机返回的文件路径或大小无效'));
    }
    return saved.path;
  },

  async uploadNodePasteImage(
    missionId: string,
    nodeId: string,
    payload: Blob | { dataBase64: string },
  ): Promise<{ ok: boolean; path: string; machine: string; mime: string; bytes: number }> {
    const url = `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/paste-image`;
    if (payload instanceof Blob) {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': payload.type || 'application/octet-stream',
        },
        body: payload,
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        path?: string;
        machine?: string;
        mime?: string;
        bytes?: number;
        error?: { kind?: string; message?: string };
      };
      if (!res.ok || !data.path) {
        const err = new Error(data.error?.message ?? `HTTP ${res.status}`) as Error & {
          kind?: string;
          status?: number;
        };
        err.kind = data.error?.kind;
        err.status = res.status;
        throw err;
      }
      return {
        ok: Boolean(data.ok),
        path: data.path,
        machine: data.machine ?? 'local',
        mime: data.mime ?? 'image/png',
        bytes: data.bytes ?? payload.size,
      };
    }

    return daemonFetch<{ ok: boolean; path: string; machine: string; mime: string; bytes: number }>(
      url,
      {
        method: 'POST',
        body: JSON.stringify({ dataBase64: payload.dataBase64 }),
      },
    );
  },

  async listMissions(existing: Mission[] = []): Promise<Mission[]> {
    const existingMap = new Map(existing.map((m) => [m.id, m]));
    const data = await daemonFetch<{ missions?: RawDaemonSnapshot[] }>('/api/ui/missions');
    return (data.missions ?? []).map((s) => mapDaemonSnapshotToMission(s, existingMap.get(s.mission.id)));
  },

  async syncMissions(previous?: MissionSync): Promise<MissionSync> {
    // Bound the URL even on installations with hundreds of Missions. Omitted
    // positions are returned in full, never interpreted as deleted Missions.
    const base = previous?.cursor.slice(0, 6000) ?? '';
    const result = await daemonFetch<{
      missions?: RawDaemonSnapshot[];
      changes?: Array<{ cursor: string; patch: Partial<RawDaemonSnapshot> } | null>;
    }>(`/api/ui/missions?sync=${base}`);
    // Older Servers ignore the query and send a complete list.
    if (Array.isArray(result.missions)) return { cursor: '', snapshots: result.missions };
    if (!Array.isArray(result.changes)) throw new Error('Invalid Mission sync response');
    const tokens = base.split(',');
    const snapshots = result.changes.map((change, index) => {
      const old = previous?.snapshots[index];
      if (!change && old) return old;
      const next = { ...old, ...change?.patch };
      if (!change || !next.mission?.id || !Array.isArray(next.nodes)) {
        throw new Error('Incomplete Mission sync response');
      }
      tokens[index] = change.cursor;
      return next as RawDaemonSnapshot;
    });
    return { cursor: tokens.slice(0, snapshots.length).join(','), snapshots };
  },

  async getMission(missionId: string, existing?: Mission): Promise<{ mission: Mission; machines: DaemonMachineInfo[] }> {
    const snap = await daemonFetch<RawDaemonSnapshot>(`/api/ui/missions/${encodeURIComponent(missionId)}`);
    return {
      mission: mapDaemonSnapshotToMission(snap, existing),
      machines: snap.machines ?? [],
    };
  },

  async verifyPaper(projectUrl: string, machine: string, login: boolean, signal: AbortSignal, directory?: string) {
    return daemonFetch<{ name: string; different?:string[] }>(`/api/ui/overleaf/${login ? 'login' : 'verify'}`, {
      method: 'POST', signal, body: JSON.stringify({ projectUrl, machine, directory }),
    });
  },

  async createMission(mission: Mission, overleaf?: OverleafConfig): Promise<Mission> {
    const payload = {
      overleaf,
      mission: {
        version: 1,
        mission: {
          id: mission.id,
          name: mission.name,
          template: normalizeMissionTemplate(mission.template),
          background: mission.background,
          knowledge: mission.knowledge,
        },
        nodes: mission.nodes.map((n) => ({
          id: n.id,
          description: n.description,
          parent: n.parent,
          hc: {
            machine: n.hc.machine,
            space: n.hc.space,
            tag: n.hc.tag,
            address: null,
          },
          workspace: {
            path: n.workspace.path,
            isolation: n.workspace.isolation ?? 'none',
            ...(n.workspace.inheritFrom ? { inherit_from: n.workspace.inheritFrom } : {}),
          },
          agent: n.agent
            ? {
                client: n.agent.client,
                session_id: null,
                role: n.agent.role,
                config: n.agent.config,
              }
            : null,
        })),
        shared: { dir: 'shared' },
      },
      agentsMd: mission.agentsMd,
    };
    const snap = await daemonFetch<RawDaemonSnapshot>('/api/ui/missions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return mapDaemonSnapshotToMission(snap);
  },

  reconcileMission(
    missionId: string,
    options: { dryRun: boolean; respawnStopped?: boolean },
  ): Promise<DaemonReconcileResult> {
    const qs = new URLSearchParams({
      dry_run: String(options.dryRun),
      respawn_stopped: String(options.respawnStopped ?? false),
    });
    return daemonFetch<DaemonReconcileResult>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/reconcile?${qs.toString()}`,
      { method: 'POST', body: '{}' },
    );
  },

  listHcTerminals(params?: {
    machine?: string;
    space?: string;
    unmanagedOnly?: boolean;
  }): Promise<{ terminals: HcLiveTerminalInfo[]; herdrSpaces: HerdrSpaceInfo[] }> {
    const qs = new URLSearchParams();
    if (params?.machine) qs.set('machine', params.machine);
    if (params?.space) qs.set('space', params.space);
    if (params?.unmanagedOnly) qs.set('unmanaged_only', 'true');
    const q = qs.toString() ? `?${qs.toString()}` : '';
    return daemonFetch(`/api/ui/hc/terminals${q}`);
  },

  adoptNodes(
    missionId: string,
    terminals: AdoptTerminalInput[],
  ): Promise<{ ok: boolean; adopted: Array<{ id: string; hcAddress?: string | null }> }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/nodes/adopt`, {
      method: 'POST',
      body: JSON.stringify({ terminals }),
    });
  },

  addNode(
    missionId: string,
    node: MuhoNode,
    spawn = true,
    command?: string,
  ): Promise<{ ok: boolean; node?: { reconcileState?: ReconcileState; hcAddress?: string | null } }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/nodes`, {
      method: 'POST',
      body: JSON.stringify({
        spawn,
        ...(command ? { command } : {}),
        node: {
          id: node.id,
          ...(node.name?.trim() ? { name: node.name.trim() } : {}),
          description: node.description,
          parent: node.parent,
          hc: {
            machine: node.hc.machine,
            space: node.hc.space,
            tag: node.hc.tag,
            address: null,
          },
          workspace: {
            path: node.workspace.path,
            isolation: node.workspace.isolation ?? 'none',
            ...(node.workspace.inheritFrom ? { inherit_from: node.workspace.inheritFrom } : {}),
          },
          agent: node.agent
            ? {
                client: node.agent.client,
                session_id: null,
                role: node.agent.role,
                config: node.agent.config,
              }
            : null,
          ...(node.permissions ? { permissions: node.permissions } : {}),
        },
      }),
    });
  },

  syncMission(missionId: string): Promise<{ ok: boolean }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/sync`, {
      method: 'POST',
      body: '{}',
    });
  },

  resumeNode(
    missionId: string,
    nodeId: string,
    options?: NodeResumeOptions,
  ): Promise<{
    ok: boolean;
    address: string;
    session_id?: string | null;
    action?: 'spawn' | 'resume';
  }> {
    const body = options?.sessionId !== undefined
      ? { sessionId: options.sessionId, bindingVersion: options.bindingVersion }
      : { fresh: Boolean(options?.fresh) };
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/resume`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  markNodeSeen(
    missionId: string,
    nodeId: string,
    completionId: string,
  ): Promise<{
    ok: boolean;
    updated: boolean;
    alreadySeen?: boolean;
    stale?: boolean;
    completionId: string | null;
    seenCompletionId: string | null;
    statusVersion: number;
    daemonInstanceId?: string;
  }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/seen`,
      {
        method: 'POST',
        body: JSON.stringify({ completionId }),
      },
    );
  },

  ensureNodeAlive(
    missionId: string,
    nodeId: string,
  ): Promise<{
    ok: boolean;
    status:
      | 'alive'
      | 'recovered'
      | 'not_agent'
      | 'machine_offline'
      | 'circuit_open'
      | 'failed';
    address: string | null;
    session_id?: string | null;
    action?: 'spawn' | 'resume';
    reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing';
    error?: string;
  }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/ensure-alive`,
      { method: 'POST', body: '{}' },
    );
  },

  sendMessage(
    missionId: string,
    nodeId: string,
    payload: { content: string; urgent?: boolean; expects_reply?: boolean },
  ): Promise<{ message_id: string; status: string; delivery_mode: string }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/send`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  async fetchNodeDiff(
    missionId: string,
    nodeId: string,
    scope: 'last_turn' | 'full',
  ): Promise<DiffFile[]> {
    const resp = await daemonFetch<DaemonTurnDiffResponse>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/diff?scope=${scope}`,
    );
    return parseUnifiedDiffToFiles(resp);
  },

  postDiffComment(
    missionId: string,
    nodeId: string,
    payload: { file: string; line?: number; snippet?: string; comment: string; urgent?: boolean },
  ): Promise<{ message_id: string; status: string }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/diff-comments`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  async fetchNodeSession(
    missionId: string,
    nodeId: string,
    tail = 40,
    signal?: AbortSignal,
  ): Promise<SessionMirrorEvent[]> {
    const resp = await daemonFetch<{
      sessionId: string;
      turns: Array<{ index: number; role: 'user' | 'assistant' | 'tool'; text: string; timestamp?: string }>;
    }>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/session?tail=${tail}`,
      { signal },
    );
    return (resp.turns ?? []).map((t) => ({
      lineOffset: t.index,
      timestamp: t.timestamp ?? '',
      type: t.role === 'user' ? 'user' : t.role === 'tool' ? 'tool_call' : 'assistant',
      summary: t.text,
      rawJson: JSON.stringify(t),
    }));
  },

  setNodeDeliveryHold(missionId: string, nodeId: string, releaseId: string | null) {
    return daemonFetch<{ delivery_hold: string | null }>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/delivery-hold`,
      {
        method: 'POST',
        body: JSON.stringify(releaseId ? { action: 'release', hold_id: releaseId } : { action: 'take' }),
      },
    );
  },

  async getNodeSessionId(missionId: string, nodeId: string, signal?: AbortSignal): Promise<string | null> {
    const resp = await daemonFetch<{ sessionId?: string | null }>(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/session?tail=1`,
      { signal },
    );
    const sid = resp.sessionId?.trim();
    return sid && sid !== 'pending' ? sid : null;
  },

  upsertKanbanCard(
    missionId: string,
    card: {
      id?: string;
      title?: string;
      status?: string;
      priority?: 'P0' | 'P1' | 'P2';
      assignee_node?: string | null;
      complexity?: CardComplexity | null;
      t_machine?: string | null;
      t_workspace?: string | null;
      depends_on?: string[];
      acceptance_type?: CardAcceptanceType;
      acceptance_criteria?: string | null;
      lifecycle?: NodeLifecycle;
      fields?: Record<string, unknown>;
      version?: number;
    },
  ): Promise<{ card: unknown }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/kanban/cards`, {
      method: 'POST',
      body: JSON.stringify(card),
    });
  },

  updateRequirement(missionId: string, cardId: string, input: { revision: string; action: string }) {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/kanban/cards/${encodeURIComponent(cardId)}/requirements`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  },

  rejectKanbanCard(
    missionId: string,
    cardId: string,
    feedback: string,
    revision: string,
    claimId: string,
  ): Promise<{ escalated: boolean; reworkCount: number; card: unknown }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/kanban/cards/${encodeURIComponent(cardId)}/reject`,
      { method: 'POST', body: JSON.stringify({ feedback, revision, claimId }) },
    );
  },

  async updateMission(
    missionId: string,
    patch: {
      name?: string;
      template?: MissionTemplate;
      overleaf?: OverleafConfig | null;
      status?: string;
      background?: string;
      knowledge?: Array<{ name: string; location: string }>;
      scheduler?: Partial<MissionSchedulerConfig>;
      recovery?: Partial<MissionRecoveryConfig>;
      notify_nodes?: boolean;
      dispatcher_client?: HarnessClient;
      dispatcher_model?: string;
      dispatcher_effort?: string;
    },
    existing?: Mission,
  ): Promise<Mission> {
    const snap = await daemonFetch<RawDaemonSnapshot>(
      `/api/ui/missions/${encodeURIComponent(missionId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    );
    return mapDaemonSnapshotToMission(snap, existing);
  },

  async listArchivedMissions(): Promise<ArchivedMission[]> {
    const data = await daemonFetch<{ missions: ArchivedMission[] }>('/api/ui/archived-missions');
    return data.missions;
  },

  setMissionArchived(missionId: string, archived: boolean): Promise<{ id: string; archivedAt: number | null }> {
    const action = archived ? 'archive' : 'restore';
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/${action}`, { method: 'POST' });
  },

  deleteMission(
    missionId: string,
    options?: { killTerminals?: boolean; archiveSessions?: boolean; purgeFiles?: boolean },
  ): Promise<{ ok: boolean; deleted: string; trashPath: string | null }> {
    const qs = new URLSearchParams({
      kill_terminals: String(options?.killTerminals ?? true),
      archive_sessions: String(options?.archiveSessions ?? true),
      purge_files: String(options?.purgeFiles ?? false),
    });
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}?${qs.toString()}`,
      { method: 'DELETE' },
    );
  },

  async listListeningPorts(machine = 'local'): Promise<ListeningPortsResponse> {
    const raw = await daemonFetch<unknown>(
      `/api/ui/ports/listening?machine=${encodeURIComponent(machine)}`,
    );
    return normalizeListeningPortsResponse(raw);
  },

  listModels(): Promise<{
    version: number;
    dispatcher_defaults?: DispatcherDefaults;
    models: GlobalModelProfile[];
  }> {
    return daemonFetch('/api/ui/models');
  },

  getDispatcherDefaults(): Promise<{ defaults: DispatcherDefaults }> {
    return daemonFetch('/api/ui/dispatch/defaults');
  },

  saveDispatcherDefaults(defaults: DispatcherDefaults): Promise<{
    defaults: DispatcherDefaults;
    catalog: { version: number; dispatcher_defaults?: DispatcherDefaults; models: GlobalModelProfile[] };
  }> {
    return daemonFetch('/api/ui/dispatch/defaults', {
      method: 'PUT',
      body: JSON.stringify(defaults),
    });
  },

  upsertModel(profile: GlobalModelProfile): Promise<{ version: number; models: GlobalModelProfile[] }> {
    return daemonFetch('/api/ui/models', { method: 'POST', body: JSON.stringify(profile) });
  },

  deleteModel(modelId: string): Promise<{ ok: boolean; catalog: { version: number; models: GlobalModelProfile[] } }> {
    return daemonFetch(`/api/ui/models/${encodeURIComponent(modelId)}`, { method: 'DELETE' });
  },

  getGlobalAgentsMd(): Promise<{ path: string; content: string }> {
    return daemonFetch('/api/ui/global/agents-md');
  },

  saveGlobalAgentsMd(content: string): Promise<{ ok: boolean; sha256: string }> {
    return daemonFetch('/api/ui/global/agents-md', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    });
  },

  getGlobalSkill(): Promise<{ path: string; content: string }> {
    return daemonFetch('/api/ui/global/skill');
  },

  saveGlobalSkill(content: string): Promise<{ ok: boolean; sha256: string }> {
    return daemonFetch('/api/ui/global/skill', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    });
  },

  getHarnesses(): Promise<{
    harnesses: Array<{
      client: HarnessClient;
      launchSyntax?: string;
      resumeSyntax: string;
      capabilities: Record<string, boolean>;
      providerMode: string;
    }>;
    machines: DaemonMachineInfo[];
    muhoHome: string;
  }> {
    return daemonFetch('/api/ui/harnesses');
  },

  discoverHarnessModels(
    client: HarnessClient,
    refresh = false,
  ): Promise<HarnessModelDiscoveryResult> {
    const qs = new URLSearchParams({ client });
    if (refresh) qs.set('refresh', 'true');
    return daemonFetch(`/api/ui/harnesses/models?${qs.toString()}`);
  },

  setDisplayFacts(display: { fg: string; bg: string; cursor: string }): Promise<{ ok: boolean }> {
    return daemonFetch('/api/ui/display', {
      method: 'PUT',
      body: JSON.stringify(display),
    });
  },

  tickScheduler(
    missionId: string,
  ): Promise<{ woke: boolean; skippedReason?: string; dispatcherProvisioned?: boolean }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/scheduler/tick`, {
      method: 'POST',
      body: '{}',
    });
  },

  triggerRecovery(
    missionId: string,
    trigger: 'network.restored' | 'system.wake' | 'machine.reconnected' = 'network.restored',
  ): Promise<{ resumedNodes: string[]; escalatedNodes: string[]; routedVia: string }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/recovery/trigger`, {
      method: 'POST',
      body: JSON.stringify({ trigger }),
    });
  },

  listArchives(params?: { mission?: string; q?: string; client?: string }): Promise<{
    archives: ArchivedSessionItem[];
  }> {
    const qs = new URLSearchParams();
    if (params?.mission) qs.set('mission', params.mission);
    if (params?.q) qs.set('q', params.q);
    if (params?.client) qs.set('client', params.client);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return daemonFetch(`/api/ui/archives${suffix}`);
  },

  archiveNode(
    missionId: string,
    nodeId: string,
    payload: {
      title?: string;
      summary?: string;
      tags?: string[];
      drop_worktree?: boolean;
    },
  ): Promise<{ ok: boolean; archive: ArchivedSessionItem }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/archive`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
  },

  getArchiveDetail(
    archiveId: string,
    tail = 20,
  ): Promise<{
    archive: ArchivedSessionItem;
    turns: Array<{ index: number; role: string; text: string; timestamp?: string }>;
  }> {
    return daemonFetch(`/api/ui/archives/${encodeURIComponent(archiveId)}?tail=${tail}`);
  },

  restoreArchive(
    archiveId: string,
    payload: {
      mission_id?: string;
      node_id?: string;
      parent?: string | null;
      machine?: string;
      workspace_path?: string;
      client?: HarnessClient;
      model?: string;
      effort?: string;
      fallback_bootstrap?: boolean;
    },
  ): Promise<{
    ok: boolean;
    node: { id: string; missionId: string };
    archive: ArchivedSessionItem;
    restoreMode: 'native' | 'context_bootstrap';
    fallbackReason: string | null;
    launchedArgv: string[];
  }> {
    return daemonFetch(`/api/ui/archives/${encodeURIComponent(archiveId)}/restore`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getNodeWorktreeStatus(
    missionId: string,
    nodeId: string,
  ): Promise<{
    isWorktree: boolean;
    dirty: boolean;
    changedFilesCount: number;
    sampleFiles: string[];
    effectivePath?: string;
  }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}/worktree-status`,
    );
  },

  deleteArchive(archiveId: string): Promise<{ ok: boolean; deleted: string }> {
    return daemonFetch(`/api/ui/archives/${encodeURIComponent(archiveId)}`, {
      method: 'DELETE',
    });
  },

  deleteKanbanCard(missionId: string, cardId: string): Promise<{ ok: boolean }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/kanban/cards/${encodeURIComponent(cardId)}`,
      { method: 'DELETE' },
    );
  },

  updateNode(
    missionId: string,
    nodeId: string,
    patch: {
      name?: string | null;
      description?: string;
      parent?: string | null;
      hc?: { machine?: string; space?: string; tag?: string };
      workspace?: { path?: string; isolation?: 'none' | 'git-worktree'; inherit_from?: string };
      agent?: {
        client?: HarnessClient;
        role?: string;
        config?: { model?: string; effort?: string };
      };
      permissions?: { spawn_machines: 'self' | 'all' | string[] } | null;
      restart?: boolean;
    },
  ): Promise<{
    ok: boolean;
    node?: unknown;
    restarted?: boolean;
    clientChanged?: boolean;
    needsRestart?: boolean;
  }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  reorderNodes(
    missionId: string,
    orderedIds: string[],
  ): Promise<{ ok: boolean; ordered_ids: string[] }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/nodes/reorder`, {
      method: 'POST',
      body: JSON.stringify({ ordered_ids: orderedIds }),
    });
  },

  deleteNode(
    missionId: string,
    nodeId: string,
    killTerminal = true,
  ): Promise<{ ok: boolean; removed: string }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/nodes/${encodeURIComponent(nodeId)}?kill_terminal=${killTerminal ? 'true' : 'false'}`,
      { method: 'DELETE' },
    );
  },

  addKanbanField(
    missionId: string,
    field: { name: string; type: 'text' | 'enum'; values?: string[] },
  ): Promise<{ schema: unknown }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/kanban/schema`, {
      method: 'PATCH',
      body: JSON.stringify({ addField: field }),
    });
  },

  resolveInboxItem(
    missionId: string,
    itemId: string,
    reply: string,
  ): Promise<{ item: unknown; deliveryMessageId?: string }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/inbox/${encodeURIComponent(itemId)}/resolve`,
      { method: 'POST', body: JSON.stringify({ reply }) },
    );
  },

  dismissInboxItem(
    missionId: string,
    itemId: string,
    note = '已读',
  ): Promise<{ item: unknown }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/inbox/${encodeURIComponent(itemId)}/resolve`,
      { method: 'POST', body: JSON.stringify({ dismiss: true, resolution: note }) },
    );
  },

  markAllInboxRead(missionId: string): Promise<{ ok: boolean; updatedCount: number }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/inbox/read-all`,
      { method: 'POST', body: '{}' },
    );
  },

  deleteInboxItem(missionId: string, itemId: string): Promise<{ ok: boolean; itemId: string }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/inbox/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    );
  },

  clearInbox(
    missionId: string,
    scope: 'resolved' | 'all' = 'resolved',
  ): Promise<{ ok: boolean; scope: 'resolved' | 'all'; deletedCount: number }> {
    return daemonFetch(
      `/api/ui/missions/${encodeURIComponent(missionId)}/inbox?scope=${encodeURIComponent(scope)}`,
      { method: 'DELETE' },
    );
  },

  saveAgentsMd(
    missionId: string,
    content: string,
    broadcast = true,
  ): Promise<{ ok: boolean; sha256: string }> {
    return daemonFetch(`/api/ui/missions/${encodeURIComponent(missionId)}/agents-md`, {
      method: 'PUT',
      body: JSON.stringify({ content, broadcast }),
    });
  },

  // ---- Global Operator Sessions (above all Missions) ----

  getOperatorDefaults(): Promise<{ defaults: OperatorDefaults; muhoHome: string }> {
    return daemonFetch('/api/ui/operators/defaults');
  },

  saveOperatorDefaults(
    defaults: OperatorDefaults,
  ): Promise<{ defaults: OperatorDefaults; muhoHome: string }> {
    return daemonFetch('/api/ui/operators/defaults', {
      method: 'PUT',
      body: JSON.stringify(defaults),
    });
  },

  listOperators(): Promise<{
    operators: OperatorSession[];
    defaults?: OperatorDefaults;
    muhoHome: string;
  }> {
    return daemonFetch('/api/ui/operators');
  },

  createOperator(input: {
    title?: string;
    client?: HarnessClient | 'terminal';
    model?: string | null;
    effort?: string | null;
    cwd?: string;
    missionId?: string;
  }): Promise<{ operator: OperatorSession; warning?: string }> {
    return daemonFetch('/api/ui/operators', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateOperator(
    id: string,
    patch: {
      title?: string;
      client?: HarnessClient | 'terminal';
      model?: string | null;
      effort?: string | null;
      cwd?: string;
      restart?: boolean;
    },
  ): Promise<{ operator: OperatorSession; restarted: boolean }> {
    return daemonFetch(`/api/ui/operators/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  restartOperator(
    id: string,
    options?: { missionId?: string; fresh?: boolean },
  ): Promise<{ operator: OperatorSession }> {
    return daemonFetch(`/api/ui/operators/${encodeURIComponent(id)}/restart`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  ensureOperatorAlive(
    id: string,
    options?: { missionId?: string },
  ): Promise<{
    ok: boolean;
    status: 'alive' | 'recovered' | 'not_agent' | 'circuit_open' | 'failed';
    operator: OperatorSession | null;
    action?: 'spawn' | 'resume';
    reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing';
    error?: string;
  }> {
    return daemonFetch(`/api/ui/operators/${encodeURIComponent(id)}/ensure-alive`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  sendOperatorText(id: string, text: string): Promise<{ ok: boolean }> {
    return daemonFetch(`/api/ui/operators/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  },

  deleteOperator(id: string, killTerminal = true): Promise<{ ok: boolean; id: string }> {
    return daemonFetch(
      `/api/ui/operators/${encodeURIComponent(id)}?kill_terminal=${killTerminal ? 'true' : 'false'}`,
      { method: 'DELETE' },
    );
  },

  // ---- ADR-0009: Top-level Devices (Machines) & Global Skill Sync ----

  listMachines(refresh = false): Promise<{ machines: MachineOverview[] }> {
    return daemonFetch(`/api/ui/machines${refresh ? '?refresh=true' : ''}`);
  },

  listSshHostSuggestions(): Promise<{ hosts: SshHostSuggestion[] }> {
    return daemonFetch('/api/ui/machines/ssh-hosts');
  },

  addMachine(payload: {
    target?: string;
    via?: string;
    name?: string;
    session?: string;
    temporary?: boolean;
    install?: boolean;
    sync_skills?: boolean;
  }): Promise<{
    ok: boolean;
    machine: DaemonMachineInfo;
    overview: MachineOverview | null;
    synced_skills: boolean;
  }> {
    return daemonFetch('/api/ui/machines', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setMachineConnection(machineName: string, enabled: boolean): Promise<{ ok: true }> {
    const action = enabled ? 'enable' : 'disable';
    return daemonFetch(`/api/ui/machines/${encodeURIComponent(machineName)}/${action}`, {
      method: 'POST',
    });
  },

  connectMachine(
    machineName: string,
  ): Promise<{ ok: boolean; machine: DaemonMachineInfo; overview: MachineOverview | null }> {
    return daemonFetch(`/api/ui/machines/${encodeURIComponent(machineName)}/connect`, {
      method: 'POST',
    });
  },

  renameMachine(
    machineName: string,
    newName: string,
    updateReferences = true,
  ): Promise<{
    ok: boolean;
    machine: DaemonMachineInfo;
    overview: MachineOverview | null;
    updated_nodes: number;
    updated_skills: number;
  }> {
    return daemonFetch(`/api/ui/machines/${encodeURIComponent(machineName)}`, {
      method: 'PATCH',
      body: JSON.stringify({ new_name: newName, update_references: updateReferences }),
    });
  },

  updateMachineHc(
    machineName: string,
  ): Promise<{ ok: boolean; result: unknown; overview: MachineOverview | null }> {
    return daemonFetch(`/api/ui/machines/${encodeURIComponent(machineName)}/update-hc`, {
      method: 'POST',
    });
  },

  removeMachine(
    machineName: string,
    force = false,
  ): Promise<{ ok: boolean; removed: string; referenced_nodes: number }> {
    return daemonFetch(
      `/api/ui/machines/${encodeURIComponent(machineName)}${force ? '?force=true' : ''}`,
      { method: 'DELETE' },
    );
  },

  getMachineTelemetry(
    machineName: string,
    options?: { refresh?: boolean; limit?: number },
  ): Promise<{ telemetry: MachineTelemetry }> {
    const qs = new URLSearchParams();
    if (options?.refresh) qs.set('refresh', 'true');
    if (options?.limit) qs.set('limit', String(options.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return daemonFetch(`/api/ui/machines/${encodeURIComponent(machineName)}/telemetry${suffix}`);
  },

  syncMachineSkills(
    machineName: string,
    options?: { force?: boolean; skill_ids?: string[] },
  ): Promise<{ ok: boolean; result: unknown }> {
    return daemonFetch(`/api/ui/machines/${encodeURIComponent(machineName)}/sync-skills`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  listSkills(refresh = false): Promise<{ skills: ManagedSkill[]; machines: MachineOverview[] }> {
    return daemonFetch(`/api/ui/skills${refresh ? '?refresh=true' : ''}`);
  },

  listLocalSkillCandidates(extraDir?: string): Promise<{ candidates: LocalSkillCandidate[] }> {
    const qs = extraDir ? `?dir=${encodeURIComponent(extraDir)}` : '';
    return daemonFetch(`/api/ui/skills/local-candidates${qs}`);
  },

  inspectGitSkills(repoUrl: string, ref?: string): Promise<GitInspectResponse> {
    return daemonFetch('/api/ui/skills/inspect-git', {
      method: 'POST',
      body: JSON.stringify({ repo_url: repoUrl, ...(ref ? { ref } : {}) }),
    });
  },

  importSkill(payload: {
    source_type: 'git' | 'local_copy' | 'manual';
    repo_url?: string;
    subpath?: string;
    subpaths?: string[];
    ref?: string;
    source_path?: string;
    source_paths?: string[];
    id?: string;
    name?: string;
    description?: string;
    content?: string;
    overwrite?: boolean;
    sync?: boolean;
  }): Promise<{ ok: boolean; skill: ManagedSkill | null; skills: ManagedSkill[]; sync: unknown }> {
    return daemonFetch('/api/ui/skills/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getSkillDetail(id: string): Promise<SkillDetailResponse> {
    return daemonFetch(`/api/ui/skills/${encodeURIComponent(id)}`);
  },

  updateSkill(
    id: string,
    patch: {
      enabled?: boolean;
      target_machines?: 'all' | string[];
      content?: string;
      name?: string;
      description?: string;
      sync?: boolean;
    },
  ): Promise<{ ok: boolean; skill: ManagedSkill; sync: unknown }> {
    return daemonFetch(`/api/ui/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  updateGitSkill(
    id: string,
    sync = true,
  ): Promise<{ ok: boolean; skill: ManagedSkill; sync: unknown }> {
    return daemonFetch(`/api/ui/skills/${encodeURIComponent(id)}/update`, {
      method: 'POST',
      body: JSON.stringify({ sync }),
    });
  },

  deleteSkill(id: string, sync = true): Promise<{ ok: boolean; deleted: ManagedSkill }> {
    return daemonFetch(
      `/api/ui/skills/${encodeURIComponent(id)}?sync=${sync ? 'true' : 'false'}`,
      { method: 'DELETE' },
    );
  },

  syncSkills(options?: {
    machine?: string;
    skill_id?: string;
    force?: boolean;
  }): Promise<{ ok: boolean; results: Record<string, unknown> }> {
    return daemonFetch('/api/ui/skills/sync', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },

  getGlossaryDefaults(): Promise<{ defaults: GlossaryDefaults; muhoHome: string }> {
    return daemonFetch('/api/ui/glossary/defaults');
  },

  updateGlossaryDefaults(
    patch: Partial<GlossaryDefaults>,
  ): Promise<{ defaults: GlossaryDefaults; muhoHome: string }> {
    return daemonFetch('/api/ui/glossary/defaults', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  listGlossary(options?: {
    missionId?: string | null;
    scope?: 'all' | 'mission' | 'global';
    status?: 'all' | 'basket' | 'done' | 'queued' | 'explaining' | 'error';
    q?: string;
  }): Promise<{ items: GlossaryItem[]; defaults: GlossaryDefaults }> {
    const qs = new URLSearchParams();
    if (options?.missionId !== undefined && options.missionId !== null) {
      qs.set('mission_id', options.missionId);
    } else if (options?.missionId === null) {
      qs.set('mission_id', 'null');
    }
    if (options?.scope) qs.set('scope', options.scope);
    if (options?.status) qs.set('status', options.status);
    if (options?.q) qs.set('q', options.q);
    const query = qs.toString();
    return daemonFetch(`/api/ui/glossary${query ? `?${query}` : ''}`);
  },

  createGlossaryItem(payload: {
    term: string;
    mission_id?: string | null;
    context_snippet?: string;
    source_node_id?: string | null;
    source_client?: string | null;
    source_workspace?: string | null;
    user_note?: string;
    status?: 'queued' | 'done';
    summary?: string;
    context_meaning?: string;
    example?: string;
    tags?: string[];
    aliases?: string[];
  }): Promise<{ item: GlossaryItem; existingMatch: GlossaryItem | null }> {
    return daemonFetch('/api/ui/glossary', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateGlossaryItem(
    itemId: string,
    patch: {
      term?: string;
      mission_id?: string | null;
      context_snippet?: string;
      user_note?: string;
      summary?: string;
      context_meaning?: string;
      example?: string;
      tags?: string[];
      aliases?: string[];
      status?: 'queued' | 'explaining' | 'done' | 'error';
      user_edited?: boolean;
    },
  ): Promise<{ item: GlossaryItem }> {
    return daemonFetch(`/api/ui/glossary/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteGlossaryItem(itemId: string): Promise<{ ok: boolean; id: string }> {
    return daemonFetch(`/api/ui/glossary/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    });
  },

  clearGlossaryBasket(missionId?: string | null): Promise<{ ok: boolean; cleared: number }> {
    return daemonFetch('/api/ui/glossary/clear-basket', {
      method: 'POST',
      body: JSON.stringify({ mission_id: missionId ?? null }),
    });
  },

  explainGlossaryBatch(payload: {
    item_ids?: string[];
    mission_id?: string | null;
    client?: HarnessClient;
    model?: string;
    effort?: string;
    custom_instructions?: string;
  }): Promise<{
    explained: GlossaryItem[];
    failed: GlossaryItem[];
    client: HarnessClient;
    model?: string;
    effort?: string;
    durationMs: number;
  }> {
    return daemonFetch('/api/ui/glossary/explain', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getGitSyncStatus(options?: {
    missionId?: string;
    fetch?: boolean;
  }): Promise<GitSyncStatusMap> {
    const params = new URLSearchParams();
    if (options?.missionId) params.set('mission', options.missionId);
    if (options?.fetch) params.set('fetch', '1');
    const qs = params.toString();
    return daemonFetch(`/api/ui/git/sync-status${qs ? `?${qs}` : ''}`);
  },

  // ============================================================================
  // ADR-0011: Global SuperAgent Console, Message Cancel & Live Attention APIs
  // ============================================================================

  async listBotTasks(): Promise<BotTask[]> {
    const raw = await daemonFetch<{tasks?: unknown}>('/api/ui/superagent/tasks');
    if (!Array.isArray(raw?.tasks)) return [];
    return raw.tasks.filter((task): task is BotTask => task &&
      ['missionId', 'cardId', 'roundId', 'goal', 'targetNode', 'status'].every(key =>
        typeof task[key] === 'string' && task[key].length > 0) &&
      ['receipt','messageId','reason','acceptance','conclusion','evidence'].every(key =>
        task[key] == null || typeof task[key] === 'string') &&
      ['pending','missing'].every(key => task[key] == null ||
        (Array.isArray(task[key]) && task[key].every((item: unknown) => typeof item === 'string'))));
  },

  async getSuperAgentState(): Promise<{
    state: SuperAgentRuntimeState;
    config: SuperAgentConfig;
    feishu: ReturnType<typeof normalizeFeishuStatus>;
    attentionCount: number;
    muhoHome: string;
  }> {
    const raw = await daemonFetch<{
      state?: unknown;
      config?: unknown;
      feishu?: unknown;
      attentionCount?: unknown;
      muhoHome?: unknown;
    }>('/api/ui/superagent/state');
    return {
      state: normalizeSuperAgentState(raw?.state),
      config: normalizeSuperAgentConfig(raw?.config),
      feishu: normalizeFeishuStatus(raw?.feishu),
      attentionCount: typeof raw?.attentionCount === 'number' ? raw.attentionCount : 0,
      muhoHome: typeof raw?.muhoHome === 'string' ? raw.muhoHome : '~/.muho',
    };
  },

  async updateSuperAgentConfig(patch: {
    client?: HarnessClient;
    model?: string | null;
    effort?: string | null;
    auto_rotate_turns?: number;
    proactive_callbacks?: boolean;
    restart?: boolean;
  }): Promise<{
    config: SuperAgentConfig;
    state: SuperAgentRuntimeState;
    restarted: boolean;
  }> {
    const raw = await daemonFetch<{
      config?: unknown;
      state?: unknown;
      restarted?: unknown;
    }>('/api/ui/superagent/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    return {
      config: normalizeSuperAgentConfig(raw?.config),
      state: normalizeSuperAgentState(raw?.state),
      restarted: Boolean(raw?.restarted),
    };
  },

  async listSuperAgentEntries(options?: {
    includeFolded?: boolean;
    limit?: number;
  }): Promise<SuperAgentEntry[]> {
    const params = new URLSearchParams();
    if (options?.includeFolded === false) params.set('include_folded', 'false');
    if (typeof options?.limit === 'number') params.set('limit', String(options.limit));
    const qs = params.toString();
    const raw = await daemonFetch<{ entries?: unknown }>(
      `/api/ui/superagent/entries${qs ? `?${qs}` : ''}`,
    );
    if (!Array.isArray(raw?.entries)) return [];
    return raw.entries
      .map((item) => normalizeSuperAgentEntry(item))
      .filter((item): item is SuperAgentEntry => item !== null);
  },

  async sendSuperAgentMessage(payload: {
    text: string;
    focusMissionId?: string | null;
    focusNodeId?: string | null;
    mentions?: SuperAgentMention[];
    replyToId?: string | null;
    idempotencyKey?: string;
  }): Promise<{ ok: boolean; entry: SuperAgentEntry | null; delivery: 'sent' | 'queued' }> {
    const raw = await daemonFetch<{
      ok?: unknown;
      entry?: unknown;
      delivery?: unknown;
    }>('/api/ui/superagent/messages', {
      method: 'POST',
      body: JSON.stringify({
        text: payload.text,
        focus_mission_id: payload.focusMissionId ?? null,
        focus_node_id: payload.focusNodeId ?? null,
        mentions: payload.mentions ?? [],
        reply_to_id: payload.replyToId ?? null,
        idempotency_key: payload.idempotencyKey ?? globalThis.crypto?.randomUUID?.(),
      }),
    });
    return {
      ok: Boolean(raw?.ok),
      entry: normalizeSuperAgentEntry(raw?.entry),
      delivery: raw?.delivery === 'sent' ? 'sent' : 'queued',
    };
  },

  async rotateSuperAgent(summary?: string): Promise<{
    ok: boolean;
    rotated: boolean;
    memoryPath: string;
    state: SuperAgentRuntimeState;
  }> {
    const raw = await daemonFetch<{
      ok?: unknown;
      rotated?: unknown;
      memoryPath?: unknown;
      state?: unknown;
    }>('/api/ui/superagent/rotate', {
      method: 'POST',
      body: JSON.stringify(summary ? { summary } : {}),
    });
    return {
      ok: Boolean(raw?.ok),
      rotated: Boolean(raw?.rotated),
      memoryPath: typeof raw?.memoryPath === 'string' ? raw.memoryPath : 'MEMORY.md',
      state: normalizeSuperAgentState(raw?.state),
    };
  },

  async controlSuperAgent(action: 'stop' | 'resume', state: SuperAgentRuntimeState) {
    const response = await daemonFetch<{ state: unknown }>(`/api/ui/superagent/${action}`, {
      method: 'POST',
      body: JSON.stringify({ hc_address: state.hc_address, pause_id: state.pause_id }),
    });
    return normalizeSuperAgentState(response.state);
  },

  async restartSuperAgent(options?: {
    fresh?: boolean;
    missionId?: string;
  }): Promise<{ ok: boolean; state: SuperAgentRuntimeState }> {
    const raw = await daemonFetch<{ ok?: unknown; state?: unknown }>(
      '/api/ui/superagent/restart',
      {
        method: 'POST',
        body: JSON.stringify({
          fresh: Boolean(options?.fresh),
          ...(options?.missionId ? { mission_id: options.missionId } : {}),
        }),
      },
    );
    return {
      ok: Boolean(raw?.ok),
      state: normalizeSuperAgentState(raw?.state),
    };
  },

  async ensureSuperAgentAlive(missionId?: string): Promise<{
    ok: boolean;
    status: string;
    error?: string;
    state: SuperAgentRuntimeState;
  }> {
    const raw = await daemonFetch<{
      ok?: unknown;
      status?: unknown;
      error?: unknown;
      state?: unknown;
    }>('/api/ui/superagent/ensure-alive', {
      method: 'POST',
      body: JSON.stringify(missionId ? { mission_id: missionId } : {}),
    });
    return {
      ok: Boolean(raw?.ok),
      status: typeof raw?.status === 'string' ? raw.status : 'unknown',
      ...(typeof raw?.error === 'string' ? { error: raw.error } : {}),
      state: normalizeSuperAgentState(raw?.state),
    };
  },

  async listGlobalAttention(options?: {
    missionId?: string;
    all?: boolean;
    limit?: number;
  }): Promise<GlobalLiveAttentionItem[]> {
    const params = new URLSearchParams();
    if (options?.missionId) params.set('mission', options.missionId);
    if (options?.all) params.set('all', 'true');
    if (typeof options?.limit === 'number') params.set('limit', String(options.limit));
    const qs = params.toString();
    const raw = await daemonFetch<{ items?: unknown }>(
      `/api/ui/attention${qs ? `?${qs}` : ''}`,
    );
    if (!Array.isArray(raw?.items)) return [];
    return raw.items
      .map((it) => normalizeGlobalAttentionItem(it))
      .filter((it): it is GlobalLiveAttentionItem => it !== null);
  },

  cancelMessage(
    messageId: string,
    missionId?: string,
  ): Promise<{
    ok: boolean;
    cancelled: boolean;
    messageId: string;
    missionId?: string;
    toNode?: string;
    currentStatus?: string;
  }> {
    return daemonFetch(`/api/ui/messages/${encodeURIComponent(messageId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(missionId ? { mission_id: missionId } : {}),
    });
  },
};

const VALID_SA_STATUSES: ReadonlySet<SuperAgentHcStatus> = new Set([
  'idle',
  'working',
  'done',
  'blocked',
  'error',
  'stopped',
]);

const VALID_SA_ROLES: ReadonlySet<SuperAgentEntryRole> = new Set([
  'user',
  'assistant',
  'action',
  'event',
]);

const VALID_SA_KINDS: ReadonlySet<SuperAgentEntryKind> = new Set([
  'chat',
  'tool_loop',
  'delivery_track',
  'delegation_event',
  'silent_ack',
  'system',
]);

const FEISHU_STATES = new Map<string, MessageKey>([
  ['disabled', '已关闭'], ['connecting', '连接中'], ['idle', '等待连接'],
  ['connected', '已连接'], ['reconnecting', '正在重连'],
  ['failed', '连接或投递异常'], ['invalid_config', '请检查配置和文件权限'],
]);

export function normalizeFeishuStatus(raw: unknown) {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const label = typeof value.state === 'string' && FEISHU_STATES.get(value.state);
  if (!label) return null;
  const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
  return { get label() { return tr(label); }, pending: count(value.pending), unconfirmed: count(value.unconfirmed) };
}

export function normalizeSuperAgentConfig(raw: unknown): SuperAgentConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const client =
    typeof obj.client === 'string' && VALID_HARNESS_CLIENTS.has(obj.client as HarnessClient)
      ? (obj.client as HarnessClient)
      : 'codex';
  return {
    client,
    ...(typeof obj.model === 'string' && obj.model.trim() ? { model: obj.model.trim() } : {}),
    ...(typeof obj.effort === 'string' && obj.effort.trim() ? { effort: obj.effort.trim() } : {}),
    auto_rotate_turns:
      typeof obj.auto_rotate_turns === 'number' && obj.auto_rotate_turns >= 10
        ? obj.auto_rotate_turns
        : 40,
    proactive_callbacks:
      typeof obj.proactive_callbacks === 'boolean' ? obj.proactive_callbacks : true,
  };
}

export function normalizeSuperAgentState(raw: unknown): SuperAgentRuntimeState {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const client =
    typeof obj.client === 'string' && VALID_HARNESS_CLIENTS.has(obj.client as HarnessClient)
      ? (obj.client as HarnessClient)
      : 'codex';
  const hcStatus =
    typeof obj.hc_status === 'string' && VALID_SA_STATUSES.has(obj.hc_status as SuperAgentHcStatus)
      ? (obj.hc_status as SuperAgentHcStatus)
      : 'stopped';
  return {
    pause_id: typeof obj.pause_id === 'string' ? obj.pause_id : obj.pause_id === null ? null : undefined,
    queued_prompts: typeof obj.queued_prompts === 'number' ? obj.queued_prompts : 0,
    client,
    model: typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null,
    effort: typeof obj.effort === 'string' && obj.effort.trim() ? obj.effort.trim() : null,
    cwd: typeof obj.cwd === 'string' && obj.cwd ? obj.cwd : '~/.muho/superagent',
    hc_space: typeof obj.hc_space === 'string' ? obj.hc_space : '_muho-superagent',
    hc_tag: typeof obj.hc_tag === 'string' ? obj.hc_tag : 'superagent',
    hc_address: typeof obj.hc_address === 'string' ? obj.hc_address : null,
    hc_status: hcStatus,
    session_id: typeof obj.session_id === 'string' ? obj.session_id : null,
    epoch_turns: typeof obj.epoch_turns === 'number' ? obj.epoch_turns : 0,
    auto_rotate_turns: typeof obj.auto_rotate_turns === 'number' ? obj.auto_rotate_turns : 40,
    proactive_callbacks:
      typeof obj.proactive_callbacks === 'boolean' ? obj.proactive_callbacks : true,
    active_tracks: typeof obj.active_tracks === 'number' ? obj.active_tracks : 0,
    agent_lost: Boolean(obj.agent_lost),
    agent_lost_reason: typeof obj.agent_lost_reason === 'string' ? obj.agent_lost_reason : null,
    harness_version: typeof obj.harness_version === 'string' ? obj.harness_version : null,
    installed_harness_version:
      typeof obj.installed_harness_version === 'string' ? obj.installed_harness_version : null,
    latest_harness_version:
      typeof obj.latest_harness_version === 'string' ? obj.latest_harness_version : null,
    harness_version_stale: Boolean(obj.harness_version_stale),
  };
}

export function mergeSuperAgentEntries(
  prev: SuperAgentEntry[],
  incoming: SuperAgentEntry[],
): SuperAgentEntry[] {
  if (incoming.length === 0) return prev;
  const byId = new Map<string, SuperAgentEntry>();
  for (const item of prev) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(
    (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
  );
}

export function normalizeSuperAgentEntry(raw: unknown): SuperAgentEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id) return null;
  const role: SuperAgentEntryRole =
    typeof obj.role === 'string' && VALID_SA_ROLES.has(obj.role as SuperAgentEntryRole)
      ? (obj.role as SuperAgentEntryRole)
      : 'assistant';
  const kind: SuperAgentEntryKind =
    typeof obj.kind === 'string' && VALID_SA_KINDS.has(obj.kind as SuperAgentEntryKind)
      ? (obj.kind as SuperAgentEntryKind)
      : 'chat';
  const visibility: SuperAgentEntryVisibility =
    obj.visibility === 'folded' ? 'folded' : 'visible';
  const meta =
    obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>)
      : {};
  return {
    id: obj.id,
    reply_to_id: typeof obj.reply_to_id === 'string' ? obj.reply_to_id : null,
    epoch_session_id: typeof obj.epoch_session_id === 'string' ? obj.epoch_session_id : null,
    role,
    kind,
    visibility,
    content: typeof obj.content === 'string' ? obj.content : '',
    focus_mission_id: typeof obj.focus_mission_id === 'string' ? obj.focus_mission_id : null,
    focus_node_id: typeof obj.focus_node_id === 'string' ? obj.focus_node_id : null,
    linked_message_id: typeof obj.linked_message_id === 'string' ? obj.linked_message_id : null,
    meta,
    created_at: typeof obj.created_at === 'number' ? obj.created_at : Date.now(),
  };
}

export function normalizeGlobalAttentionItem(raw: unknown): GlobalLiveAttentionItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id || typeof obj.missionId !== 'string') return null;
  const rawKind = typeof obj.kind === 'string' ? obj.kind : 'need_human';
  const kind: GlobalLiveAttentionItem['kind'] =
    rawKind === 'blocked_dialog' ||
    rawKind === 'error' ||
    rawKind === 'machine_offline' ||
    rawKind === 'drift'
      ? rawKind
      : 'need_human';
  const options = Array.isArray(obj.options)
    ? obj.options.filter((x): x is string => typeof x === 'string')
    : [];
  return {
    id: obj.id,
    missionId: obj.missionId,
    missionName: typeof obj.missionName === 'string' && obj.missionName ? obj.missionName : obj.missionId,
    nodeId: typeof obj.nodeId === 'string' ? obj.nodeId : null,
    nodeName: typeof obj.nodeName === 'string' ? obj.nodeName : null,
    kind,
    title: typeof obj.title === 'string' ? obj.title : '',
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    question: typeof obj.question === 'string' ? obj.question : '',
    options,
    status: obj.status === 'resolved' ? 'resolved' : 'open',
    autoResolved: Boolean(obj.autoResolved),
    resolutionText: typeof obj.resolutionText === 'string' ? obj.resolutionText : null,
    createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
    resolvedAt: typeof obj.resolvedAt === 'number' ? obj.resolvedAt : null,
  };
}

export function normalizeMissionFileList(
  raw: unknown,
  fallbackScope: MissionFileScope,
  fallbackPath: string,
): MissionFileListResponse {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: MissionFileEntry[] = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name : '';
    const path = typeof rec.path === 'string' ? rec.path : name;
    if (!name) continue;
    const type: MissionFileEntry['type'] =
      rec.type === 'dir' || rec.type === 'symlink' ? rec.type : 'file';
    const rawSym = rec.symlinkTargetKind;
    const symlinkTargetKind: MissionFileEntry['symlinkTargetKind'] =
      rawSym === 'dir' || rawSym === 'file' || rawSym === 'broken' || rawSym === 'outside_root'
        ? rawSym
        : undefined;
    entries.push({
      name,
      path,
      type,
      ...(symlinkTargetKind ? { symlinkTargetKind } : {}),
      size: typeof rec.size === 'number' && Number.isFinite(rec.size) ? rec.size : 0,
      mtimeMs: typeof rec.mtimeMs === 'number' && Number.isFinite(rec.mtimeMs) ? rec.mtimeMs : 0,
      readable: typeof rec.readable === 'boolean' ? rec.readable : true,
    });
  }

  const scopeVal =
    typeof obj.scope === 'string' && (obj.scope === 'shared' || obj.scope.startsWith('node:'))
      ? (obj.scope as MissionFileScope)
      : fallbackScope;

  return {
    scope: scopeVal,
    machine: typeof obj.machine === 'string' && obj.machine ? obj.machine : 'local',
    rootPath: typeof obj.rootPath === 'string' ? obj.rootPath : '',
    path: typeof obj.path === 'string' ? obj.path : fallbackPath,
    entries,
    truncated: Boolean(obj.truncated),
    totalCount:
      typeof obj.totalCount === 'number' && Number.isFinite(obj.totalCount)
        ? obj.totalCount
        : entries.length,
  };
}

const VALID_FILE_READ_STATUSES = new Set<MissionFileReadStatus>([
  'ok',
  'too_large',
  'binary',
  'image',
]);

export function normalizeMissionFileRead(
  raw: unknown,
  fallbackScope: MissionFileScope,
  fallbackPath: string,
): MissionFileReadResponse {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const scopeVal =
    typeof obj.scope === 'string' && (obj.scope === 'shared' || obj.scope.startsWith('node:'))
      ? (obj.scope as MissionFileScope)
      : fallbackScope;
  const rawStatus = typeof obj.status === 'string' ? obj.status : 'binary';
  const status: MissionFileReadStatus = VALID_FILE_READ_STATUSES.has(
    rawStatus as MissionFileReadStatus,
  )
    ? (rawStatus as MissionFileReadStatus)
    : 'binary';
  const relPath = typeof obj.path === 'string' ? obj.path : fallbackPath;
  const fallbackName = relPath.split('/').pop() || relPath || 'file';

  return {
    scope: scopeVal,
    machine: typeof obj.machine === 'string' && obj.machine ? obj.machine : 'local',
    path: relPath,
    absPath: typeof obj.absPath === 'string' ? obj.absPath : relPath,
    isExternal: Boolean(obj.isExternal),
    name: typeof obj.name === 'string' && obj.name ? obj.name : fallbackName,
    size: typeof obj.size === 'number' && Number.isFinite(obj.size) ? obj.size : 0,
    mtimeMs: typeof obj.mtimeMs === 'number' && Number.isFinite(obj.mtimeMs) ? obj.mtimeMs : 0,
    maxPreviewBytes:
      typeof obj.maxPreviewBytes === 'number' && Number.isFinite(obj.maxPreviewBytes)
        ? obj.maxPreviewBytes
        : 512 * 1024,
    status,
    isMarkdown: typeof obj.isMarkdown === 'boolean' ? obj.isMarkdown : undefined,
    language: typeof obj.language === 'string' ? obj.language : undefined,
    lineCount:
      typeof obj.lineCount === 'number' && Number.isFinite(obj.lineCount)
        ? obj.lineCount
        : undefined,
    content: typeof obj.content === 'string' ? obj.content : undefined,
  };
}
