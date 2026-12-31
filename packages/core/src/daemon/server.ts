import { randomBytes, randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  existsSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path';
import { machineShell, windowsCliShim, windowsHarnessArgv } from '../system/windows.ts';
import {
  type HcAttachStream,
  type HcClient,
  type HcDisplayFacts,
  type HcEventSubscription,
  HcRpcError,
  type HcTerminal,
} from '@muho/hc-client';
import {
  type CardAcceptanceType,
  type CardComplexity,
  type EffortLevel,
  type GlobalModelProfile,
  type GlossaryDefaults,
  HARNESS_CLI_ENUM_TEXT,
  HARNESS_CLIENT_IDS,
  HARNESS_DESCRIPTORS,
  type HarnessClient,
  HarnessClientSchema,
  type KnowledgeRef,
  type KanbanCard,
  KanbanCardSchema,
  isMachineAllowedForNode,
  type MissionFile,
  MissionFileSchema,
  type MissionRecoveryConfig,
  type MissionSchedulerConfig,
  type MissionTemplate,
  MissionTemplateSchema,
  normalizeMissionTemplate,
  type NodeConfig,
  NodeConfigSchema,
  type NodeLifecycle,
  type NodePermissions,
  NodePermissionsSchema,
  type NodeRole,
  NodeRoleSchema,
  parseMissionYaml,
  resolveHarnessClientAlias,
  type ServerIdentity,
  SuperAgentMentionSchema,
} from '@muho/shared';
import type { ServerWebSocket } from 'bun';
import { eq, inArray } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import {
  DeliveryEngine,
  InvalidTargetError,
  RateLimitedError,
  type SendMessageReceipt,
} from '../comm/delivery.ts';
import { InboxDecisionConflict, SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import { type MuhoDatabaseHandle, openMuhoDatabase } from '../db/index.ts';
import { kanbanCards as kanbanCardsTable, messages as messagesTable } from '../db/schema.ts';
import {
  MAX_ATTACHMENT_BYTES,
  MissionFilesError,
  type MissionFileScope,
  MissionFilesService,
  type ResolvedScopeRoot,
} from '../files/mission-files.ts';
import { GitChangesError, GitChangesService } from '../git/git-changes.ts';
import { ensureNodeWorktree, TurnDiffService } from '../git/turn-diff.ts';
import { type GlossaryExplainRunner, GlossaryService } from '../glossary/glossary-service.ts';
import {
  evaluatePreToolUsePayload,
  mergeGatedAgyHooks,
  mergeGatedClaudeHooks,
  mergeGatedCodexHooks,
  mergeGatedKimiHooks,
  mergeGatedMcodeHooks,
  renderMcodeHookShim,
  renderMcodeHookWindowsShim,
  renderOmpMuhoHookScript,
  resolveMcodeDataDir,
  syncRemoteFileIfChanged,
} from '../harnesses/codex-assets.ts';
import {
  getHarnessAdapter,
  localTrustAssets,
  listHarnessMetadata,
  prepareLocalSessionObserver,
  resolveMcodeAutoApprove,
  unwrapShellWrappedArgv,
  wrapArgvWithShellProfile,
} from '../harnesses/index.ts';
import { isAgyArtifactCandidate, projectAgyArtifactStatus } from '../harnesses/agy-artifact.ts';
import { WorkspaceTrustAutoConfirmer } from '../harnesses/workspace-trust.ts';
import {
  type CompletionObservation,
  isValidCompletionId,
  newCompletionId,
  reduceCompletionBatch,
  reduceCompletionIntent,
} from './completion-state.ts';
import { discoverHarnessModels } from '../harnesses/model-discovery.ts';
import { InvalidTranscript, isSessionId, SessionBindingService, SessionConflict } from '../harnesses/session-binding.ts';
import { isKnownChildSession } from '../harnesses/session-lineage.ts';
import { SessionMirrorService } from '../harnesses/session-mirror.ts';
import { redactSecrets } from '../storage/redact.ts';
import { HerdrSpaceSyncService } from '../herdr-sync.ts';
import { MachineOperationError, MachineService } from '../machines/machine-service.ts';
import {
  closePortControlMaster,
  isValidMachineName,
  listLocalListeningPorts,
  listRemoteListeningPorts,
  MAX_GLOBAL_PORT_TUNNELS,
  MAX_GLOBAL_SSH_PORT_TUNNELS,
  MAX_PORT_TUNNELS_PER_TOKEN,
  MAX_SSH_PORT_TUNNELS_PER_TOKEN,
  MAX_WS_BACKPRESSURE_BYTES,
  PORT_TUNNEL_CLOSE_LIMIT_EXCEEDED,
  PORT_TUNNEL_CLOSE_TOKEN_REVOKED,
  type PortTunnelController,
  PortTunnelSession,
  SshStdioPortTunnelSession,
  validatePortTunnelParams,
  validateSshTarget,
} from '../ports/port-tunnel.ts';
import {
  buildManagedLabels,
  isAgentTerminalFallenBackToShell,
  type ReconcileLaunchContext,
  reconcileMission,
  resolveHcParentForTargetMachine,
  stripMuhoLabels,
} from '../reconciler.ts';
import { KanbanSchedulerService, SchedulerQuotaError } from '../scheduler/kanban-scheduler.ts';
import { RecoveryMonitorService, type RecoveryTriggerKind } from '../scheduler/recovery-monitor.ts';
import { recordTaskAnswer } from '../superagent/task-ledger.ts';
import { TaskRoutingService } from '../superagent/task-routing.ts';
import {
  GateError,
  operatorInput,
  type Requirement,
  reviewInput,
  type Claim,
} from '../shared/requirements.ts';
import {
  type KanbanBoardSchema,
  KanbanConflictError,
  KanbanCycleError,
  KanbanService,
} from '../shared/kanban.ts';
import { SharedSpaceError, SharedSpaceService } from '../shared/shared-space.ts';
import { SkillRegistry } from '../skills/skill-registry.ts';
import { SkillSyncService } from '../skills/skill-sync.ts';
import {
  GLOBAL_ACTIVITY_MISSION_ID,
  MissionStore,
  nodeWorkspaceChanged,
  sha256Hex,
  writeAtomicFile,
} from '../storage/mission-store.ts';
import { ModelCatalogService } from '../storage/model-catalog.ts';
import { BindingConflict, OverleafBindings } from './overleaf-binding.ts';
import { PaperController } from './paper-controller.ts';
import { type RestorePlanResult, SessionArchiveService } from '../storage/session-archive.ts';
import {
  HARNESS_CLIENTS,
  HarnessUpdateService,
  type LocalHarnessProbe,
  type StaleHarnessNodeRef,
} from '../system/harness-update-service.ts';
import { HcUpdateService } from '../system/hc-update-service.ts';
import {
  type NotificationSenderFn,
  SystemNotificationService,
} from '../system/notification-service.ts';
import {
  type ExternalTargetOpener,
  OpenTargetError,
  openExternalTarget,
  resolveOpenTarget,
} from '../system/open-target.ts';
import {
  detectRuntimeMode,
  getMuhoBuildInfo,
  isNewerSemver,
  type MuhoRuntimeMode,
  type SystemInfoResponse,
} from '../system/runtime-info.ts';
import {
  RouterInputError,
  SUPERAGENT_OPERATOR_ID,
  SuperAgentService,
} from '../superagent/superagent-service.ts';
import { MuhoUpdateService, type UpdateChannel } from '../system/update-service.ts';
import { buildThinClientScript, pushThinClientIfChanged } from '../tunnel/thin-client.ts';
import { TunnelManager } from '../tunnel/tunnel-manager.ts';
import { FeishuService } from '../feishu/service.ts';
import { OpenVikingMemory } from '../superagent/openviking.ts';
import { OpenVikingTools } from '../superagent/openviking-tools.ts';
import { MemoryError } from '../superagent/openviking-client.ts';
import type { FeishuTransport } from '../feishu/transport.ts';
import {
  DaemonAuthManager,
  type DaemonRuntimeInfo,
  isLoopbackIp,
  type OperatorAuthDetail,
} from './auth.ts';
import { loadOrCreateServerIdentity } from './identity.ts';

export interface MuhoDaemonOptions {
  muhoHome: string;
  hc: HcClient;
  host?: string;
  port?: number;
  publicHubUrl?: string;
  webDistDir?: string;
  maxNodesPerMission?: number;
  maxTreeDepth?: number;
  /** Disable background hc events.subscribe & sweep timers in lightweight unit tests. */
  enableBackgroundLoops?: boolean;
  /**
   * Opt-in sync of Muho-managed terminals into Herdr App's `herdr-app` hc document.
   * Disabled by default so Muho stays decoupled from Herdr App's internal Space/Tab layout.
   */
  syncHerdrApp?: boolean;
  /** Optional override for local machine `$HOME` in SkillSyncService (primarily for isolated tests). */
  localHomeDir?: string;
  /** Optional custom runner for Glossary batch explanations (primarily for tests). */
  glossaryRunner?: GlossaryExplainRunner;
  /** Optional runtime mode override (primarily for tests). */
  runtimeMode?: MuhoRuntimeMode;
  /** Optional override for Herdr releases URL (primarily for tests). */
  hcReleasesUrl?: string;
  /** Optional override for GitHub API base URL (primarily for tests). */
  githubApiBaseUrl?: string;
  /** Optional override for binary execPath in self-update tests. */
  selfUpdateExecPath?: string;
  /** Optional override for desktop `.app`/`.AppImage` bundle path in desktop self-update tests. */
  selfUpdateDesktopAppPath?: string;
  /** Optional override for current version in self-update tests. */
  currentVersionOverride?: string;
  /** Optional custom fetch function for update checks (primarily for tests). */
  updateFetchFn?: typeof fetch;
  /** Optional custom local Harness binary probe (primarily for tests). */
  harnessProbeFn?: () => Promise<Record<HarnessClient, LocalHarnessProbe>>;
  /** Optional custom local Harness update command executor (primarily for tests). */
  harnessUpdateCmdFn?: (
    command: string,
    client: HarnessClient,
  ) => Promise<{
    ok: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }>;
  /** Optional custom OS notification sender (primarily for tests). */
  notificationSender?: NotificationSenderFn;
  /** Optional platform override for notification driver (primarily for tests). */
  notificationPlatform?: NodeJS.Platform;
  /** Optional custom external URL/path opener (primarily for tests). */
  externalOpener?: ExternalTargetOpener;
  /** Callback invoked when Operator requests a graceful Daemon restart. */
  onRestartRequested?: (options: { reason?: string }) => Promise<void> | void;
  /** ADR-0010: Headless server mode (disables osascript notifications, /api/ui/open & /api/ui/clipboard). */
  headless?: boolean;
  /** ADR-0010: Explicitly allow binding to `0.0.0.0` (rejected by default). */
  allowInsecureBind?: boolean;
  /** ADR-0010: Explicitly allow plaintext HTTP pairing over non-loopback/non-Tailscale networks. */
  allowInsecureHttpPairing?: boolean;
  /** Optional display name override for `$MUHO_HOME/identity.json`. */
  displayName?: string;
  /** ADR-0011 D5: Inbound debounce window (ms) before escalating `blocked` states (default 2500 when background loops enabled, 0 otherwise). */
  blockedDebounceMs?: number;
  /** ADR-0011 D3: Coalescing batch window (ms) for SuperAgent Tier-2 settled callbacks (default 1200 when background loops enabled, 0 otherwise). */
  superagentCallbackBatchMs?: number;
  /** Isolated transport with manual outbox draining for integration tests. */
  feishuTransport?: FeishuTransport;
}

type WsData =
  | { kind: 'mission_events'; missionId: string; clientTokenId?: string | null }
  | { kind: 'system_events'; desktopNotify: boolean; clientTokenId?: string | null }
  | { kind: 'superagent_stream'; clientTokenId?: string | null }
  | {
      kind: 'node_terminal';
      missionId: string;
      nodeId: string;
      cols: number;
      rows: number;
      observe: boolean;
      history: number;
      display?: HcDisplayFacts;
      attachStream?: HcAttachStream;
      msgQueue?: Promise<void>;
      pendingMessages?: number;
      clientTokenId?: string | null;
      windowId?: string | null;
      lastPongAt?: number;
      closed?: boolean;
    }
  | {
      kind: 'operator_terminal';
      operatorId: string;
      cols: number;
      rows: number;
      observe: boolean;
      history: number;
      display?: HcDisplayFacts;
      attachStream?: HcAttachStream;
      msgQueue?: Promise<void>;
      pendingMessages?: number;
      clientTokenId?: string | null;
      windowId?: string | null;
      lastPongAt?: number;
      closed?: boolean;
    }
  | {
      kind: 'port_tunnel';
      machine: string;
      sshTarget?: string;
      port: number;
      clientTokenId?: string | null;
      portTunnel?: PortTunnelController;
    };

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const MAX_FS_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_AUTH_BODY_BYTES = 8 * 1024;
const MAX_JSON_API_BODY_BYTES = 4 * 1024 * 1024;
const MAX_SERVER_REQUEST_BODY_BYTES = 24 * 1024 * 1024;
const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_WS_PENDING_MESSAGES = 256;
const ASK_HUMAN_RATE_WINDOW_MS = 60_000;
const ASK_HUMAN_RATE_LIMIT_PER_NODE = 12;

function clampInt(raw: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

function clampWsCols(raw: unknown, fallback = 120): number {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return clampInt(n, 10, 500, fallback);
}

function clampWsRows(raw: unknown, fallback = 40): number {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return clampInt(n, 4, 200, fallback);
}

function clampWsHistory(raw: unknown, fallback = 500): number {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return clampInt(n, 0, 10_000, fallback);
}

function hasRawPathTraversal(rawUrl: string): boolean {
  const schemeIdx = rawUrl.indexOf('://');
  const pathStart = schemeIdx >= 0 ? rawUrl.indexOf('/', schemeIdx + 3) : 0;
  if (pathStart < 0) return false;
  const queryIdx = rawUrl.indexOf('?', pathStart);
  const hashIdx = rawUrl.indexOf('#', pathStart);
  const endIdx =
    queryIdx >= 0 && hashIdx >= 0
      ? Math.min(queryIdx, hashIdx)
      : queryIdx >= 0
        ? queryIdx
        : hashIdx >= 0
          ? hashIdx
          : rawUrl.length;
  const rawPath = rawUrl.slice(pathStart, endIdx);
  if (rawPath.includes('..') || rawPath.includes('\\') || rawPath.includes('//')) {
    return true;
  }
  const lower = rawPath.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    return true;
  }
  return false;
}

const ALLOWED_HUMAN_OPERATOR_SENDERS = new Set(['user:web', 'operator:cli', 'user:feishu']);

function sanitizeOperatorSender(
  rawFrom: unknown,
  isSuperAgent: boolean,
  actorHeader: string | undefined,
): string {
  if (isSuperAgent) return 'operator:superagent';
  if (typeof rawFrom === 'string') {
    const trimmed = rawFrom.trim();
    if (ALLOWED_HUMAN_OPERATOR_SENDERS.has(trimmed)) return trimmed;
  }
  if (actorHeader === 'operator:cli') return 'operator:cli';
  return 'user:web';
}

function isBinaryUploadApiPath(reqPath: string): boolean {
  return (
    reqPath.endsWith('/attachments') ||
    reqPath.endsWith('/pasted-images') ||
    reqPath.endsWith('/files/upload') ||
    reqPath.endsWith('/files/content') ||
    reqPath.endsWith('/shared/upload')
  );
}

async function readBoundedBody(c: Context, maxWireBytes: number): Promise<Uint8Array> {
  const stream = c.req.raw.body;
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxWireBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel error
        }
        throw new MissionFilesError('payload_too_large', 'Upload exceeds 16 MiB limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return out;
}

function normalizeDisplayCell(raw: unknown): [number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined;
  const width = Math.round(Number(raw[0]));
  const height = Math.round(Number(raw[1]));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return [Math.max(2, Math.min(256, width)), Math.max(2, Math.min(256, height))];
}

function parseDisplayCellQuery(url: URL): [number, number] | undefined {
  const rawW = url.searchParams.get('cellW');
  const rawH = url.searchParams.get('cellH');
  if (!rawW || !rawH) return undefined;
  return normalizeDisplayCell([Number(rawW), Number(rawH)]);
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function computeTreeDepth(nodes: NodeConfig[], parentId: string | null): number {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let depth = 1;
  let curr = parentId;
  while (curr) {
    depth += 1;
    curr = byId.get(curr)?.parent ?? null;
    if (depth > 32) break;
  }
  return depth;
}

/** Cycle-safe check whether `ancestorId` is a parent or higher ancestor of `targetId`. */
function isAncestorNode(
  nodes: ReadonlyArray<{ id: string; parent?: string | null; parentId?: string | null }>,
  ancestorId: string,
  targetId: string,
): boolean {
  if (ancestorId === targetId) return false;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([targetId]);
  let cursor = byId.get(targetId);
  while (cursor) {
    const parent = cursor.parent ?? cursor.parentId ?? null;
    if (!parent) return false;
    if (parent === ancestorId) return true;
    if (visited.has(parent)) return false;
    visited.add(parent);
    cursor = byId.get(parent);
  }
  return false;
}

const SHELL_EXECUTABLES = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'csh',
  'tcsh',
  'ksh',
  'ash',
  'login',
  'tmux',
  'screen',
]);

const WRAPPER_EXECUTABLES = new Set([
  'env',
  'sudo',
  'nohup',
  'time',
  'caffeinate',
  'exec',
  'setsid',
  'nice',
  'ionice',
  'timeout',
  'stdbuf',
  'unbuffer',
  'script',
  'rlwrap',
]);

export function normalizeAppExecutable(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
  if (
    !trimmed ||
    (trimmed.startsWith('-') && !SHELL_EXECUTABLES.has(trimmed.slice(1).toLowerCase()))
  ) {
    return null;
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) return null;
  const baseRaw = (trimmed.split(/[\\/]/).pop() ?? trimmed).replace(/\.(exe|cmd|bat)$/i, '');
  const base = baseRaw.replace(/^-+/, '').toLowerCase();
  if (!base || SHELL_EXECUTABLES.has(base) || WRAPPER_EXECUTABLES.has(base)) {
    return null;
  }
  const harnessMatch = resolveHarnessClientAlias(base);
  if (harnessMatch) return harnessMatch;
  if (base === 'bun' || base === 'bunx') return 'bun';
  if (base === 'node' || base === 'nodejs') return 'node';
  if (
    base === 'python' ||
    base === 'python2' ||
    base === 'python3' ||
    /^python3\.\d+$/.test(base)
  ) {
    return 'python';
  }
  if (base === 'neovim' || base === 'nvim') return 'nvim';
  if (base === 'docker-compose') return 'docker';
  if (base === 'rustc') return 'cargo';
  return base;
}

function extractAppFromCommandTokens(tokens: string[]): string | null {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]?.trim();
    if (!token) continue;
    const base = (token.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, '') ?? token).replace(/^-+/, '').toLowerCase();
    // Unwrap `sh -c "..."` / `zsh -lc "..."`
    if (SHELL_EXECUTABLES.has(base)) {
      const flag = tokens[i + 1]?.trim();
      const inner = tokens[i + 2]?.trim();
      if (flag && /^-[a-z]*c$/i.test(flag) && inner) {
        return extractAppFromCommandTokens(inner.split(/\s+/));
      }
      continue;
    }
    if (WRAPPER_EXECUTABLES.has(base)) {
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) || token.startsWith('-')) {
      continue;
    }
    const normalized = normalizeAppExecutable(token);
    if (normalized) return normalized;
  }
  return null;
}

export function detectNodeRunningApp(options: {
  live?: HcTerminal;
  agentClient?: string | null;
  cmd?: string | null;
}): string | null {
  const { live, agentClient, cmd } = options;
  if (agentClient) {
    return normalizeAppExecutable(agentClient) ?? agentClient;
  }

  // Prefer OSC 7501 status.app if reported by a TUI
  const fromStatus = normalizeAppExecutable(live?.status?.app);
  if (fromStatus) return fromStatus;

  // Inspect live foreground process (check argv first to catch `node /.../codex` or `env bun ...`)
  const fgArgv = live?.foreground?.argv ?? [];
  for (const token of fgArgv.slice(0, 3)) {
    const matchedHarness = resolveHarnessClientAlias(token);
    if (matchedHarness) {
      return matchedHarness;
    }
  }

  const fromFgName = normalizeAppExecutable(live?.foreground?.name);
  if (fromFgName) return fromFgName;

  if (fgArgv.length > 0) {
    const fromFgArgv = extractAppFromCommandTokens(fgArgv);
    if (fromFgArgv) return fromFgArgv;
  }

  // If terminal is live and foreground is an idle shell (e.g. zsh/bash), treat as plain Terminal
  if (live?.state === 'live' && live.foreground?.name) {
    const fgBase = (live.foreground.name.split(/[\\/]/).pop()?.replace(/\.exe$/i, '') ?? live.foreground.name)
      .replace(/^-+/, '')
      .toLowerCase();
    if (SHELL_EXECUTABLES.has(fgBase)) {
      return null;
    }
  }

  // Fallback to configured startup command for pure terminal nodes
  if (cmd?.trim()) {
    const fromCmd = extractAppFromCommandTokens(cmd.trim().split(/\s+/));
    if (fromCmd) return fromCmd;
  }

  // Fallback to initial terminal argv
  if (live?.argv && live.argv.length > 0) {
    const fromArgv = extractAppFromCommandTokens(live.argv);
    if (fromArgv) return fromArgv;
  }

  return null;
}

export interface GitWorkspaceSyncStatus {
  isGit: boolean;
  repoRoot: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  fetchedAt: number | null;
  fetchFailed: boolean;
  checkedAt: number;
}

type TrustTarget =
  | { kind: 'node'; missionId: string; nodeId: string }
  | { kind: 'operator'; operatorId: string };

interface StartupProbe {
  target: TrustTarget;
  sessionLaunchId?: string | null;
  launchAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface GitFetchState {
  attemptedAt: number;
  fetchedAt: number | null;
  failed: boolean;
}

const GIT_STATUS_CHECK_SCRIPT = [
  'if ROOT=$(git rev-parse --show-toplevel 2>/dev/null); then',
  '  printf "GIT=1\\n"',
  '  printf "ROOT=%s\\n" "$ROOT"',
  '  printf "BRANCH=%s\\n" "$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"',
  '  UP="$(git rev-parse --abbrev-ref --symbolic-full-name \'@{u}\' 2>/dev/null || true)"',
  '  printf "UPSTREAM=%s\\n" "$UP"',
  '  if [ -n "$UP" ]; then',
  '    printf "AB=%s\\n" "$(git rev-list --left-right --count "HEAD...$UP" 2>/dev/null || true)"',
  '  fi',
  'else',
  '  printf "GIT=0\\n"',
  'fi',
].join('\n');

function parseGitStatusScriptOutput(
  output: string,
  fetchState: GitFetchState | undefined,
  checkedAt: number,
): GitWorkspaceSyncStatus {
  let isGit = false;
  let repoRoot: string | null = null;
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;

  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (line === 'GIT=1') {
      isGit = true;
    } else if (line.startsWith('ROOT=')) {
      repoRoot = line.slice('ROOT='.length).trim() || null;
    } else if (line.startsWith('BRANCH=')) {
      const val = line.slice('BRANCH='.length).trim();
      branch = val || null;
    } else if (line.startsWith('UPSTREAM=')) {
      const val = line.slice('UPSTREAM='.length).trim();
      upstream = val || null;
    } else if (line.startsWith('AB=')) {
      const parts = line.slice('AB='.length).trim().split(/\s+/);
      const a = Number.parseInt(parts[0] ?? '0', 10);
      const b = Number.parseInt(parts[1] ?? '0', 10);
      if (Number.isFinite(a) && a >= 0) ahead = a;
      if (Number.isFinite(b) && b >= 0) behind = b;
    }
  }

  return {
    isGit,
    repoRoot,
    branch,
    upstream,
    ahead,
    behind,
    fetchedAt: fetchState?.fetchedAt ?? null,
    fetchFailed: fetchState?.failed ?? false,
    checkedAt,
  };
}

const PROTECTED_CONTROL_FILENAMES = new Set([
  'auth.json',
  'daemon.json',
  'feishu.json',
  'openviking.json',
  'server-credentials.json',
  'servers.yaml',
  'update-config.json',
  'update-cache.json',
  'hc-update-cache.json',
  'muho.db',
  'muho.db-wal',
  'muho.db-shm',
]);

const KNOWN_HARNESS_SESSION_MARKERS = [
  '/.codex/',
  '/.claude/',
  '/.gemini/',
  '/.pi/',
  '/.omp/',
  '/.kimi/',
  '/.minimax/',
  '/opencode/',
  '/tmp/',
  '/var/folders/',
];

function parseNodePermissions(raw: string | null | undefined): NodePermissions | undefined {
  if (!raw) return undefined;
  try {
    const parsed = NodePermissionsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function expandLocalHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function isWithinOrEqualLocal(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isForbiddenControlPlanePath(rawPath: string, muhoHome: string): boolean {
  if (!rawPath || rawPath.includes('\0')) return true;
  const normalizedSlashes = rawPath.trim().replace(/\\/g, '/');
  if (!normalizedSlashes) return true;
  const segments = normalizedSlashes.split('/').filter(Boolean);
  if (segments.includes('..')) return true;
  const lower = normalizedSlashes.toLowerCase();
  if (
    lower === '/etc' ||
    lower.startsWith('/etc/') ||
    lower === '/proc' ||
    lower.startsWith('/proc/') ||
    lower === '/sys' ||
    lower.startsWith('/sys/')
  ) {
    return true;
  }
  if (segments.some((s) => s.toLowerCase() === '.muho' || s.toLowerCase() === '.ssh')) {
    return true;
  }
  const absLocal = resolve(expandLocalHomePath(rawPath));
  const resolvedMuhoHome = resolve(muhoHome);
  const defaultMuhoHome = resolve(join(homedir(), '.muho'));
  const sshDir = resolve(join(homedir(), '.ssh'));
  const checkRoots = [resolvedMuhoHome, defaultMuhoHome, sshDir];
  for (const r of checkRoots) {
    if (isWithinOrEqualLocal(r, absLocal)) return true;
    try {
      if (existsSync(r)) {
        const realR = realpathSync(r);
        let probe = absLocal;
        while (!existsSync(probe)) {
          const parent = dirname(probe);
          if (parent === probe) break;
          probe = parent;
        }
        if (existsSync(probe) && isWithinOrEqualLocal(realR, realpathSync(probe))) {
          return true;
        }
      }
    } catch {
      // Ignore realpath failures on nonexistent targets
    }
  }
  return false;
}

function validateAgentStageDestination(options: {
  machine: string;
  workspaceRoot: string;
  rawDest: string;
  muhoHome: string;
}): { ok: true; destPath: string } | { ok: false; message: string } {
  const dest = options.rawDest.trim();
  if (!dest || dest.includes('\0')) {
    return { ok: false, message: 'Invalid stage destination path' };
  }
  if (isForbiddenControlPlanePath(dest, options.muhoHome)) {
    return {
      ok: false,
      message: 'Staging files into Muho control-plane or system/SSH directories is forbidden',
    };
  }
  if (options.machine === 'local') {
    const absRoot = resolve(expandLocalHomePath(options.workspaceRoot));
    const realRoot = existsSync(absRoot) ? realpathSync(absRoot) : absRoot;
    const expandedDest = expandLocalHomePath(dest);
    const candidate = isAbsolute(expandedDest)
      ? resolve(expandedDest)
      : resolve(realRoot, expandedDest);
    let probe = candidate;
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const canonicalCandidate = existsSync(probe)
      ? join(realpathSync(probe), relative(probe, candidate))
      : candidate;
    if (!isWithinOrEqualLocal(realRoot, canonicalCandidate)) {
      return {
        ok: false,
        message: `Stage destination "${dest}" escapes the node workspace sandbox`,
      };
    }
    return { ok: true, destPath: canonicalCandidate };
  }

  // Remote POSIX machine: normalize path and enforce containment within workspaceRoot
  const normDest = dest.replace(/\\/g, '/');
  if (normDest.split('/').includes('..')) {
    return { ok: false, message: `Stage destination "${dest}" cannot contain ".." segments` };
  }
  const rawRoot = options.workspaceRoot.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!rawRoot) {
    return { ok: false, message: 'Node workspace root is not configured' };
  }
  if (!normDest.startsWith('/') && !normDest.startsWith('~/') && normDest !== '~') {
    const joined = posix.normalize(`${rawRoot}/${normDest}`);
    if (joined.split('/').includes('..')) {
      return { ok: false, message: `Stage destination "${dest}" escapes workspace` };
    }
    return { ok: true, destPath: joined };
  }
  const normRoot = posix.normalize(rawRoot);
  const normAbsDest = posix.normalize(normDest);
  if (normAbsDest !== normRoot && !normAbsDest.startsWith(`${normRoot}/`)) {
    return {
      ok: false,
      message: `Stage destination "${dest}" must stay inside node workspace "${normRoot}"`,
    };
  }
  return { ok: true, destPath: normAbsDest };
}

function validateSessionTranscriptPath(rawPath: string, muhoHome: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) return false;
  if (isForbiddenControlPlanePath(trimmed, muhoHome)) return false;
  const normalized = trimmed.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const base = basename(normalized).toLowerCase();
  if (PROTECTED_CONTROL_FILENAMES.has(base)) return false;
  if (lower.endsWith('.jsonl')) {
    return true;
  }
  if (lower.endsWith('.json')) {
    return KNOWN_HARNESS_SESSION_MARKERS.some((marker) => lower.includes(marker));
  }
  return false;
}

interface NodeRestartOptions {
  forceFresh?: boolean;
  killStaleTerminal?: boolean;
  resetCircuit?: boolean;
  sessionId?: string;
  bindingVersion?: number;
}

/**
 * Central Muho Daemon (docs/architecture/06-web-api-and-security.md):
 * Hosts Hono `/api/ui/*`, `/api/agent/*`, WebSockets (`/ws/missions/:id/events`,
 * `/ws/nodes/:nid/terminal`), Cookie/Origin/Node-Token auth, and live `hc` event wiring.
 */
export class MuhoDaemon {
  readonly muhoHome: string;
  readonly host: string;
  readonly hc: HcClient;
  readonly identity: ServerIdentity;
  readonly dbHandle: MuhoDatabaseHandle;
  readonly store: MissionStore;
  private readonly overleafBindings: OverleafBindings;
  readonly papers: PaperController;
  readonly sharedSpace: SharedSpaceService;
  readonly kanban: KanbanService;
  readonly delivery: DeliveryEngine;
  readonly subs: SubscriptionAndInboxService;
  readonly mirror: SessionMirrorService;
  readonly bindings: SessionBindingService;
  readonly turnDiff: TurnDiffService;
  readonly gitChanges: GitChangesService;
  readonly missionFiles: MissionFilesService;
  readonly tunnelManager: TunnelManager;
  readonly auth: DaemonAuthManager;
  readonly modelCatalog: ModelCatalogService;
  readonly scheduler: KanbanSchedulerService;
  readonly recovery: RecoveryMonitorService;
  readonly archives: SessionArchiveService;
  readonly herdrSync: HerdrSpaceSyncService;
  readonly skillRegistry: SkillRegistry;
  readonly skillSync: SkillSyncService;
  readonly machines: MachineService;
  readonly hcUpdater: HcUpdateService;
  readonly harnessUpdater: HarnessUpdateService;
  readonly updater: MuhoUpdateService;
  readonly notifications: SystemNotificationService;
  readonly glossary: GlossaryService;
  readonly superagent: SuperAgentService;
  readonly feishu: FeishuService;
  readonly memory: OpenVikingMemory;
  readonly tasks: TaskRoutingService;
  readonly app: Hono;

  private readonly maxNodesPerMission: number;
  private readonly maxTreeDepth: number;
  private readonly webDistDir?: string;
  private readonly enableBackgroundLoops: boolean;
  private readonly syncHerdrApp: boolean;
  private readonly localHomeDir?: string;
  private readonly runtimeMode: MuhoRuntimeMode;
  private readonly externalOpener?: ExternalTargetOpener;
  private readonly onRestartRequested?: (options: { reason?: string }) => Promise<void> | void;
  private readonly headless: boolean;
  private readonly allowInsecureBind: boolean;
  private readonly allowInsecureHttpPairing: boolean;
  private readonly publicHubUrl?: string;
  private restartScheduled = false;

  private server: ReturnType<typeof Bun.serve<WsData>> | null = null;
  private hcEventSub: HcEventSubscription | null = null;
  private sleepMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private sleepPollInFlight = false;
  private updateCheckTimer: ReturnType<typeof setInterval> | null = null;
  private muhoUpdateCheckTimer: ReturnType<typeof setInterval> | null = null;
  private ptyHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private wakeFollowupTimers = new Set<ReturnType<typeof setTimeout>>();
  private lastMachineStates = new Map<string, string>();
  private readonly pendingMachineEnables = new Set<string>();
  private kanbanWatchers = new Map<string, () => void>();
  private readonly missionEventSockets = new Map<string, Set<ServerWebSocket<WsData>>>();
  private readonly systemEventSockets = new Set<ServerWebSocket<WsData>>();
  private readonly superagentStreamSockets = new Set<ServerWebSocket<WsData>>();
  private readonly desktopNotifySockets = new Set<ServerWebSocket<WsData>>();
  private readonly portTunnelSockets = new Set<ServerWebSocket<WsData>>();
  private readonly socketsByTokenId = new Map<string, Set<ServerWebSocket<WsData>>>();
  private readonly requestPeerIps = new WeakMap<Request, string>();
  private readonly terminalControllers = new Map<string, ServerWebSocket<WsData>>();
  private readonly terminalSocketsByNode = new Map<string, Set<ServerWebSocket<WsData>>>();
  private readonly terminalAddrToNode = new Map<string, { missionId: string; nodeId: string }>();
  private readonly terminalAddrToOperator = new Map<string, string>();
  /** Addresses intentionally killed by Muho (restart/delete/stop); suppresses spurious watchdog `finished` alerts. */
  private readonly intentionallyKilledAddresses = new Map<string, number>();
  private static readonly INTENTIONAL_KILL_TTL_MS = 60_000;
  /** Timestamp (ms) of latest intentional launch/resume per Mission Node (`${missionId}:${nodeId}`). */
  private readonly recentNodeLaunchAt = new Map<string, number>();
  private readonly idleAgents = new Map<string, { since: number; turn: number; binding: number }>();
  private readonly idleReleases = new Map<string, Promise<void>>();
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;
  private idleSweep: Promise<void> | null = null;
  /** Timestamp (ms) of latest intentional launch/resume per Operator (`operatorId`). */
  private readonly recentOperatorLaunchAt = new Map<string, number>();
  private readonly workspaceTrust = new WorkspaceTrustAutoConfirmer();
  private readonly startupProbes = new Map<string, StartupProbe>();
  private trustStopped = false;
  private botLifecycle: Promise<void> = Promise.resolve();
  /** In-flight auto-recovery promises deduplicated per Mission Node (`${missionId}:${nodeId}`). */
  private readonly nodeRecoveryInflight = new Map<
    string,
    Promise<{
      ok: boolean;
      status: 'alive' | 'recovered' | 'not_agent' | 'machine_offline' | 'circuit_open' | 'failed';
      address: string | null;
      session_id: string | null;
      action?: 'spawn' | 'resume';
      reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing';
      error?: string;
    }>
  >();
  /** In-flight auto-recovery promises deduplicated per Operator (`operatorId`). */
  private readonly operatorRecoveryInflight = new Map<
    string,
    Promise<{
      ok: boolean;
      status: 'alive' | 'recovered' | 'not_agent' | 'circuit_open' | 'failed';
      operator: ReturnType<MissionStore['getOperatorSession']>;
      action?: 'spawn' | 'resume';
      reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing';
      error?: string;
    }>
  >();
  /** Per-target auto-recovery circuit breaker to avoid infinite respawn loops when a CLI exits immediately. */
  private readonly recoveryCircuitState = new Map<
    string,
    { attempts: number; lastAttemptAt: number; lastError: string | null }
  >();
  private static readonly RECOVERY_CIRCUIT_WINDOW_MS = 2 * 60_000;
  private static readonly RECOVERY_CIRCUIT_MAX_ATTEMPTS = 2;
  /** Active working spans tracked in memory for accurate 24h busy-time rollups. */
  private readonly activeWorkingNodes = new Map<string, { missionId: string; sinceTs: number }>();
  private lastActivityFlushAt = 0;
  private static readonly ACTIVITY_FLUSH_INTERVAL_MS = 30_000;
  /** Cap a single unflushed working span so OS sleep/wake gaps never inflate busy time. */
  private static readonly ACTIVITY_MAX_SPAN_CHUNK_MS = 5 * 60_000;
  /** Serializes hc event handling per terminal address so back-to-back events never race on state transitions. */
  private readonly hcEventLocks = new Map<string, Promise<void>>();
  /** Unique process-instance identifier so frontend clients reset monotonic version state across Daemon restarts. */
  readonly daemonInstanceId = newCompletionId('di');
  /** Single process-wide monotonic counter for node runtime state commits (never reset on node recreate). */
  private statusVersionSeq = 0;
  private readonly nodeStatusVersions = new Map<string, number>();
  /** Monotonic per-process ingress sequence to discard probes superseded by newer real status events. */
  private hcIngressSeq = 0;
  private readonly latestStatusIngressByAddr = new Map<string, number>();
  private readonly pendingSnapshotProbes = new Set<string>();
  /** Cached git branch behind/ahead status per unique `(machine, cwd)` workspace. */
  private readonly gitStatusCache = new Map<string, GitWorkspaceSyncStatus>();
  private readonly gitFetchStates = new Map<string, GitFetchState>();
  private readonly gitFetchInflight = new Map<string, Promise<void>>();
  private readonly gitStatusInflight = new Map<
    string,
    { forceFetch: boolean; promise: Promise<GitWorkspaceSyncStatus> }
  >();
  private static readonly GIT_STATUS_CACHE_TTL_MS = 25_000;
  private static readonly GIT_FETCH_COOLDOWN_MS = 5 * 60_000;
  private static readonly GIT_PROBE_MAX_CONCURRENCY = 4;
  private gitProbeActive = 0;
  private readonly gitProbeHighQueue: Array<() => void> = [];
  private readonly gitProbeNormalQueue: Array<{ start: () => void; fetchKey?: string }> = [];
  /** Coalesces concurrent `refreshAndSyncNodeSession` calls per `(missionId, nodeId)`. */
  private readonly sessionRefreshFlights = new Map<
    string,
    {
      startSig: string;
      promise: Promise<void>;
      trailing: {
        promise: Promise<void>;
        resolve: () => void;
        reject: (err: unknown) => void;
      } | null;
    }
  >();
  /** Latest UI terminal display palette (defaults to Porcelain light so newly spawned TUIs match Muho's default canvas). */
  private activeDisplayFacts: HcDisplayFacts = {
    fg: '#1f2328',
    bg: '#ffffff',
    cursor: '#1f2328',
  };
  private readonly initialPort: number;
  private readonly askHumanBuckets = new Map<string, number[]>();
  private runtimeInfo: DaemonRuntimeInfo | null = null;

  constructor(options: MuhoDaemonOptions) {
    this.muhoHome = resolve(options.muhoHome);
    this.host = options.host ?? '127.0.0.1';
    this.hc = options.hc;
    this.webDistDir = options.webDistDir;
    this.maxNodesPerMission = options.maxNodesPerMission ?? 16;
    this.maxTreeDepth = options.maxTreeDepth ?? 4;
    this.enableBackgroundLoops = options.enableBackgroundLoops ?? true;
    this.syncHerdrApp = options.syncHerdrApp ?? false;
    this.localHomeDir = options.localHomeDir;
    this.runtimeMode = options.runtimeMode ?? detectRuntimeMode();
    this.externalOpener = options.externalOpener;
    this.onRestartRequested = options.onRestartRequested;
    this.headless = options.headless ?? false;
    this.allowInsecureBind = options.allowInsecureBind ?? false;
    this.allowInsecureHttpPairing = options.allowInsecureHttpPairing ?? false;
    this.publicHubUrl = options.publicHubUrl?.replace(/\/$/, '');
    this.identity = loadOrCreateServerIdentity(this.muhoHome, {
      displayName: options.displayName,
    });

    const initialPort = options.port ?? 3721;
    this.initialPort = initialPort;
    this.dbHandle = openMuhoDatabase(join(this.muhoHome, 'muho.db'));
    this.store = new MissionStore({ muhoHome: this.muhoHome, db: this.dbHandle.db });
    this.papers = new PaperController({
      store: this.store, hc: this.hc, headless: this.headless, serverId: this.identity.server_id,
      notify: (id) => this.broadcastMissionEvent(id, { type: 'paper.changed' }),
    });
    this.overleafBindings = new OverleafBindings({
      papers: this.papers,
      store: this.store,
      maxNodes: this.maxNodesPerMission,
      defaultClient: () => this.modelCatalog.getDispatcherDefaults().client,
      startNode: async (id, binding, moved) => {
        const { nodeId, directory } = binding;
        const result = await this.ensureAgentNodeAlive(id, nodeId);
        if (!result.ok || !result.address) throw new Error('Maintainer unavailable.');
        let terminal = await this.hc.terminalGet(result.address);
        const machineOf = (address:string) => address.includes('/') ? address.split('/')[0] : 'local';
        if (terminal.state !== 'live' || terminal.labels['muho.mission'] !== id ||
            terminal.labels['muho.node'] !== nodeId) {
          throw new Error('Maintainer terminal mismatch.');
        }
        const changedMachine=machineOf(terminal.address)!==binding.machine;
        if (terminal.cwd !== directory || changedMachine) {
          const active = this.store.readMissionYaml(id).mission.overleaf;
          if (!moved || active?.generation !== binding.generation || active.state !== 'pending') {
            throw new Error('Maintainer workspace mismatch.');
          }
          const client = this.store.getNodeRow(id, nodeId)?.client;
          const next=await this.restartOrResumeNode(id, nodeId, {
            forceFresh: changedMachine || client === 'omp' || client === 'mcode',
          });
          terminal=await this.hc.terminalGet(next.address);
          if(terminal.state!=='live'||machineOf(terminal.address)!==binding.machine||terminal.cwd!==directory||
              terminal.labels['muho.mission']!==id||terminal.labels['muho.node']!==nodeId){
            throw new Error('Maintainer did not start on the selected machine.');
          }
        }
      },
    });
    this.sharedSpace = new SharedSpaceService(this.store);
    this.kanban = new KanbanService(this.store);
    this.auth = new DaemonAuthManager({
      muhoHome: this.muhoHome,
      port: initialPort,
      host: this.host,
      publicHubUrl: this.publicHubUrl,
      sqlite: this.dbHandle.sqlite,
    });
    this.delivery = new DeliveryEngine({
      isRouterPaused: () => this.superagent?.paused,
      store: this.store,
      sharedSpace: this.sharedSpace,
      hc: this.hc,
      onDeliveryUpdate: (ev) => {
        this.superagent?.onDeliveryStatusUpdate(ev);
        if (ev.status === 'cancelled') {
          for (const messageId of ev.messageIds) this.tasks?.cancelled(messageId);
        }
        this.broadcastMissionEvent(ev.missionId, { type: 'delivery.updated', ...ev });
      },
      getRecentLaunchAt: (missionId, nodeId) =>
        this.recentNodeLaunchAt.get(`${missionId}:${nodeId}`),
      isChangingSession: (missionId, nodeId) => this.bindings.isChanging(missionId, nodeId),
      onEnsureAgentAlive: async (missionId, nodeId) => {
        await this.ensureAgentNodeAlive(missionId, nodeId, { trigger: 'delivery' });
      },
      onAutoConfirmTrust: async (missionId, nodeId, term) =>
        this.tryAutoConfirmNodeTrust(missionId, nodeId, term),
    });
    this.subs = new SubscriptionAndInboxService({
      onInboxStored: (item) => this.feishu?.ledger?.onInbox(item),
      store: this.store,
      delivery: this.delivery,
      hc: this.hc,
      blockedDebounceMs: options.blockedDebounceMs ?? (this.enableBackgroundLoops ? 2500 : 0),
      onBlockedConfirmed: ({ missionId, nodeId, status }) => {
        const nodeRow = this.store.getNodeRow(missionId, nodeId);
        this.superagent?.onMissionNodeSettled({
          missionId,
          nodeId,
          reason: 'blocked_confirmed',
          turn: nodeRow?.lastTurn ?? 0,
          statusMsg: status?.msg ?? null,
        });
        const missionName = this.store.getMissionRow(missionId)?.name ?? missionId;
        const nodeLabel = nodeRow?.name?.trim() || nodeId;
        const subtitle = `${missionName} / ${nodeLabel}`;
        void this.notifications
          .notify({
            type: 'node_blocked',
            title: 'Muho · 节点等待确认',
            subtitle,
            body: status?.msg?.trim() || `节点 ${nodeId} 需要人工确认或输入`,
            missionId,
            missionName,
            nodeId,
            dedupeKey: `node_blocked:${missionId}:${nodeId}`,
          })
          .catch(() => {});
      },
      onInboxChange: (missionId, item) => {
        this.broadcastMissionEvent(missionId, { type: 'inbox.updated', item });
        this.broadcastSuperAgentEvent({ type: 'attention.updated', missionId, item });
        if (item.status === 'open' && item.nodeId && item.kind === 'blocked_dialog') {
          const nodeRow = this.store.getNodeRow(missionId, item.nodeId);
          this.superagent?.onMissionNodeSettled({
            missionId,
            nodeId: item.nodeId,
            reason: 'blocked_confirmed',
            turn: nodeRow?.lastTurn ?? 0,
            statusMsg: item.summary,
          });
        }
        if (item.status === 'open') {
          const missionName = this.store.getMissionRow(missionId)?.name ?? missionId;
          const nodeRow = item.nodeId ? this.store.getNodeRow(missionId, item.nodeId) : null;
          const nodeLabel = nodeRow?.name?.trim() || item.nodeId;
          const subtitle = nodeLabel ? `${missionName} / ${nodeLabel}` : missionName;
          const body = item.summary ? `${item.title} — ${item.summary}` : item.title;
          const dedupeKey =
            item.nodeId && item.kind === 'blocked_dialog'
              ? `node_blocked:${missionId}:${item.nodeId}`
              : item.nodeId && item.kind === 'error'
                ? `node_error:${missionId}:${item.nodeId}`
                : `inbox:${missionId}:${item.id}`;
          const isBlockedDialog = item.kind === 'blocked_dialog';
          void this.notifications
            .notify({
              type: isBlockedDialog ? 'node_blocked' : 'inbox_created',
              title: isBlockedDialog ? 'Muho · 节点等待确认' : 'Muho · 需要人工介入',
              subtitle,
              body,
              missionId,
              missionName,
              nodeId: item.nodeId ?? undefined,
              dedupeKey,
            })
            .catch(() => {});
        }
      },
    });
    this.memory = new OpenVikingMemory(this.muhoHome, this.dbHandle.sqlite);
    this.mirror = new SessionMirrorService({
      store: this.store,
      hc: this.hc,
      onPage: (mirror, chunk) => {
        if (!this.memory.captures) return;
        try {
          const row = this.store.getNodeRow(mirror.missionId, mirror.nodeId);
          if (!row?.memoryLaunchAt || !row.client || row.ownership !== 'managed' ||
              row.sessionBindingState !== 'confirmed' || row.sessionId !== mirror.sessionId) return;
          const turns = getHarnessAdapter(row.client as HarnessClient).normalizeSessionTurns(chunk, 0);
          this.memory.recordTurns(mirror.sessionId, row.memoryLaunchAt, turns);
        } catch {
          // Optional indexing must not interrupt the transcript mirror.
        }
      },
    });
    this.bindings = new SessionBindingService(
      this.store, this.mirror, this.hc,
      (path) => validateSessionTranscriptPath(path, this.muhoHome),
      (row) => {
        this.broadcastMissionEvent(row.missionId, {
          type: 'session.bound', nodeId: row.id, sessionId: row.sessionId,
          bindingVersion: row.bindingVersion, state: row.sessionBindingState,
        });
        if (row.sessionBindingState === 'confirmed') {
          void this.delivery.flushTarget(row.missionId, row.id).catch(() => {});
        }
      },
    );
    this.turnDiff = new TurnDiffService(this.hc);
    this.gitChanges = new GitChangesService(this.hc);
    this.missionFiles = new MissionFilesService(this.hc, this.muhoHome);
    this.herdrSync = new HerdrSpaceSyncService(this.hc);
    this.tunnelManager = new TunnelManager({
      hc: this.hc,
      isDisabled: (machine) => this.machines.isDisabled(machine),
      localPort: initialPort,
      publicHubUrl: options.publicHubUrl,
    });
    this.modelCatalog = new ModelCatalogService(this.muhoHome);
    this.modelCatalog.ensureCatalog();
    this.scheduler = new KanbanSchedulerService({
      store: this.store,
      kanban: this.kanban,
      delivery: this.delivery,
      subs: this.subs,
      models: this.modelCatalog,
    });
    this.recovery = new RecoveryMonitorService({
      store: this.store,
      kanban: this.kanban,
      delivery: this.delivery,
      subs: this.subs,
    });
    this.archives = new SessionArchiveService({
      bindings: this.bindings,
      store: this.store,
      hc: this.hc,
      mirror: this.mirror,
      delivery: this.delivery,
    });
    this.skillRegistry = new SkillRegistry({ muhoHome: this.muhoHome });
    this.skillSync = new SkillSyncService({
      registry: this.skillRegistry,
      hc: this.hc,
      localHomeDir: options.localHomeDir,
    });
    this.machines = new MachineService({
      hc: this.hc,
      store: this.store,
      registry: this.skillRegistry,
      skillSync: this.skillSync,
      stopTransports: (name, target) => this.stopMachineTransports(name, target),
    });
    this.hcUpdater = new HcUpdateService({
      muhoHome: this.muhoHome,
      hc: this.hc,
      machines: this.machines,
      releasesUrl: options.hcReleasesUrl,
      fetchFn: options.updateFetchFn,
    });
    this.harnessUpdater = new HarnessUpdateService({
      muhoHome: this.muhoHome,
      fetchFn: options.updateFetchFn,
      probeLocalHarnessesFn: options.harnessProbeFn,
      runUpdateCommandFn: options.harnessUpdateCmdFn,
      onLocalVersionsProbed: async (versions) => {
        await this.backfillMissingHarnessVersions(versions);
      },
      onBeforeUpdate: async (client, previousVersion) => {
        if (previousVersion) {
          await this.backfillMissingHarnessVersions({ [client]: previousVersion });
        }
      },
      onAfterUpdate: async ({ client, previousVersion, currentVersion, updated }) => {
        if (!updated) return;
        this.broadcastGlobalEvent({
          type: 'system.harnesses_updated',
          client,
          previousVersion,
          currentVersion,
        });
        for (const m of this.store.listMissions()) {
          const hasLocalClientNode = this.store
            .listNodeRows(m.id)
            .some((n) => n.hcMachine === 'local' && n.client === client);
          if (hasLocalClientNode) {
            this.broadcastMissionEvent(m.id, {
              type: 'node.harness_updated',
              client,
              previousVersion,
              currentVersion,
            });
          }
        }
        const saState = await this.superagent
          .getRuntimeState(this.recentOperatorLaunchAt.get(SUPERAGENT_OPERATOR_ID))
          .catch(() => null);
        if (saState && saState.client === client) {
          this.broadcastSuperAgentEvent({ type: 'superagent.state', state: saState });
        }
      },
    });
    this.updater = new MuhoUpdateService({
      muhoHome: this.muhoHome,
      runtimeMode: this.runtimeMode,
      currentVersion: options.currentVersionOverride,
      execPath: options.selfUpdateExecPath,
      desktopAppPath: options.selfUpdateDesktopAppPath,
      githubApiBaseUrl: options.githubApiBaseUrl,
      fetchFn: options.updateFetchFn,
      onStatusChange: (status) => {
        this.broadcastGlobalEvent({ type: 'system.update_progress', status });
      },
    });
    this.notifications = new SystemNotificationService({
      muhoHome: this.muhoHome,
      platform: options.notificationPlatform,
      sender: options.notificationSender,
      disableOsFallback: this.headless,
      desktopDispatcher: {
        hasClients: () => this.desktopNotifySockets.size > 0,
        dispatch: (notification) => {
          if (this.desktopNotifySockets.size === 0) return false;
          const text = JSON.stringify({
            ts: Date.now(),
            type: 'system.notification',
            notification,
          });
          let sent = 0;
          for (const ws of this.desktopNotifySockets) {
            try {
              ws.send(text);
              sent += 1;
            } catch {
              // Ignore broken sockets
            }
          }
          return sent > 0;
        },
      },
    });
    this.glossary = new GlossaryService({
      db: this.dbHandle.db,
      store: this.store,
      modelCatalog: this.modelCatalog,
      runner: options.glossaryRunner,
    });
    this.superagent = new SuperAgentService({
      onAutoConfirmTrust: (term) => this.tryAutoConfirmOperatorTrust(SUPERAGENT_OPERATOR_ID, term),
      memory: this.memory,
      localHomeDir: this.localHomeDir,
      onEntryStored: (entry) => this.feishu?.ledger?.onEntry(entry),
      muhoHome: this.muhoHome,
      store: this.store,
      modelCatalog: this.modelCatalog,
      hc: this.hc,
      callbackBatchMs: options.superagentCallbackBatchMs ?? (this.enableBackgroundLoops ? 1200 : 0),
      transcriptPollMs: this.enableBackgroundLoops ? 900 : 0,
      onBroadcast: (ev) => this.broadcastSuperAgentEvent(ev),
      getHarnessVersionInfo: (client) => ({
        installedVersion: this.harnessUpdater.getCachedInstalledVersion(client),
        latestVersion: this.harnessUpdater.getCachedLatestVersion(client),
      }),
    });
    this.feishu = new FeishuService(this.muhoHome, this.dbHandle.sqlite, this.superagent,
      this.subs, options.feishuTransport);
    this.subs.onTaskAnswer = (...args) => recordTaskAnswer(this.store, ...args);
    this.tasks = new TaskRoutingService({
      store: this.store,
      hc: this.hc,
      kanban: this.kanban,
      delivery: this.delivery,
      scheduler: this.scheduler,
      archives: this.archives,
      superagent: this.superagent,
      launch: (missionId, node, restore) => this.launchTaskNode(missionId, node, restore),
      changed: (missionId) => {
        if (this.enableBackgroundLoops) this.startKanbanWatchers();
        this.broadcastMissionEvent(missionId, { type: 'kanban.updated' });
      },
    });
    this.superagent.setLaunchDelegate({
      launchSuperAgentTerminal: async (launchOpts) => {
        const row = this.superagent.ensureOperatorRow();
        await this.launchOperatorTerminal(row, launchOpts);
      },
      ensureSuperAgentAlive: async (aliveOpts) => {
        this.superagent.ensureOperatorRow();
        const res = await this.ensureOperatorAlive(SUPERAGENT_OPERATOR_ID, aliveOpts);
        return {
          ok: res.ok,
          status: res.status,
          address: res.operator?.hcAddress ?? null,
          error: res.error,
        };
      },
    });
    // ADR-0007 + ADR-0008: auto-archive ephemeral execution nodes after acceptance if no downstream reuse
    this.scheduler.setEphemeralArchiveHandler(async ({ missionId, nodeId, card }) => {
      const prevNode = this.store.getNodeRow(missionId, nodeId);
      const archived = await this.archives.archiveNode({
        missionId,
        nodeId,
        title: `${card.id}: ${card.title}`,
        summary: `Auto-archived after completing ephemeral Kanban card ${card.id}`,
        tags: ['ephemeral', card.id],
        kanbanCardId: card.id,
        dropWorktree: true,
        actorNode: 'system:scheduler',
      });
      if (prevNode?.hcAddress) {
        this.cancelStartupTrustProbe(prevNode.hcAddress);
        this.terminalAddrToNode.delete(prevNode.hcAddress);
      }
      this.subs.autoResolveNodeStateItems({
        missionId,
        nodeId,
        reason: 'Auto-resolved: ephemeral node archived',
        includeNeedHuman: true,
      });
      this.broadcastMissionEvent(missionId, {
        type: 'node.archived',
        nodeId,
        archiveId: archived.archive_id,
      });
    });

    this.app = this.buildHonoApp();
  }

  get info(): DaemonRuntimeInfo | null {
    return this.runtimeInfo;
  }

  broadcastMissionEvent(missionId: string, payload: Record<string, unknown>): void {
    if (payload.type === 'node.status' && payload.state === 'live' && payload.hcStatus === 'done' &&
        typeof payload.completionId === 'string' && typeof payload.nodeId === 'string') {
      this.papers.noteChange(missionId, payload.nodeId, payload.completionId);
    }
    if (['mission.updated', 'mission.deleted', 'mission.archived', 'node.removed', 'node.updated',
      'node.archived'].includes(String(payload.type))) this.papers.invalidate(missionId);
    // Other Missions have no dedicated socket. Never duplicate cards, messages or PTY
    // data on the system channel. Clients coalesce invalidations before pulling deltas.
    if (payload.type === 'node.status') {
      this.broadcastSystemEvent({ ...payload, type: 'mission.node_status', missionId });
    } else if (payload.type !== 'node.seen' && payload.type !== 'paper.changed') {
      this.broadcastSystemEvent({ type: 'mission.changed', missionId });
    }
    const sockets = this.missionEventSockets.get(missionId);
    if (!sockets || sockets.size === 0) return;
    const text = JSON.stringify({ ts: Date.now(), missionId, ...payload });
    for (const ws of sockets) {
      try {
        ws.send(text);
      } catch {
        // Ignore broken sockets
      }
    }
  }

  private bumpNodeStatusVersion(missionId: string, nodeId: string): number {
    const next = ++this.statusVersionSeq;
    this.nodeStatusVersions.set(`${missionId}:${nodeId}`, next);
    return next;
  }

  private getNodeStatusVersion(missionId: string, nodeId: string): number {
    return this.nodeStatusVersions.get(`${missionId}:${nodeId}`) ?? 0;
  }

  private broadcastSystemEvent(payload: Record<string, unknown>): void {
    if (this.systemEventSockets.size === 0) return;
    const text = JSON.stringify({ ts: Date.now(), ...payload });
    for (const ws of this.systemEventSockets) {
      try {
        ws.send(text);
      } catch {
        // Ignore broken sockets
      }
    }
  }

  private scheduleCoalescedSnapshotProbe(addr: string): void {
    if (!addr || this.pendingSnapshotProbes.has(addr)) return;
    this.pendingSnapshotProbes.add(addr);
    void this.handleHcEvent({ type: 'snapshot', terminal: addr }).finally(() => {
      this.pendingSnapshotProbes.delete(addr);
    });
  }

  broadcastGlobalEvent(payload: Record<string, unknown>): void {
    const text = JSON.stringify({ ts: Date.now(), ...payload });
    for (const sockets of this.missionEventSockets.values()) {
      for (const ws of sockets) {
        try {
          ws.send(text);
        } catch {
          // Ignore broken sockets
        }
      }
    }
    for (const ws of this.systemEventSockets) {
      try {
        ws.send(text);
      } catch {
        // Ignore broken sockets
      }
    }
  }

  private broadcastSuperAgentEvent(payload: Record<string, unknown>): void {
    const text = JSON.stringify({ ts: Date.now(), ...payload });
    for (const ws of this.superagentStreamSockets) {
      try {
        ws.send(text);
      } catch {
        // Ignore broken sockets
      }
    }
    for (const ws of this.systemEventSockets) {
      try {
        ws.send(text);
      } catch {
        // Ignore broken sockets
      }
    }
  }

  private observeSuperAgentApiCall(method: string, path: string, origins: string[]): void {
    const record = (summary: string, meta?: Record<string, unknown>) =>
      this.superagent.recordToolActionSummary(summary, meta, origins);
    // Skip noisy self-status/history calls and direct message sends (handled with richer delivery_track metadata)
    if (path.includes('/superagent') || path.endsWith('/send')) return;
    const m = /\/missions\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (!m) {
      if (method === 'GET' && path.endsWith('/attention')) {
        record('已静默检查全局 Live Attention 待办');
      } else if (method === 'GET' && path.endsWith('/missions')) {
        record('已静默检查全局 Mission 列表');
      }
      return;
    }
    const missionId = decodeURIComponent(m[1] ?? '');
    const rest = m[2] ?? '';
    if (method === 'GET' && (!rest || rest === 'nodes')) {
      record(`已静默查看 ${missionId} 拓扑与状态`, {
        missionId,
      });
    } else if (method === 'GET' && /^nodes\/([^/]+)\/session$/.test(rest)) {
      const nid = decodeURIComponent(/^nodes\/([^/]+)\/session$/.exec(rest)?.[1] ?? '');
      record(`已静默读取 @${missionId}/${nid} 最近会话输出`, {
        missionId,
        nodeId: nid,
      });
    } else if (method === 'GET' && /^nodes\/([^/]+)\/terminal-read$/.test(rest)) {
      const nid = decodeURIComponent(/^nodes\/([^/]+)\/terminal-read$/.exec(rest)?.[1] ?? '');
      record(`已静默读取 @${missionId}/${nid} 终端屏幕`, {
        missionId,
        nodeId: nid,
      });
    } else if (method === 'GET' && rest.startsWith('kanban')) {
      record(`已静默查看 ${missionId} 看板`, { missionId });
    } else if ((method === 'POST' || method === 'PATCH') && rest.startsWith('kanban')) {
      record(`已更新 ${missionId} 看板卡片`, { missionId });
    } else if (method === 'POST' && rest === 'nodes') {
      record(`已在 ${missionId} 派生新节点`, { missionId });
    } else if (method === 'POST' && /^inbox\/([^/]+)\/resolve$/.test(rest)) {
      record(`已代为批复 ${missionId} 待办请示`, { missionId });
    }
  }

  getSystemInfo(): SystemInfoResponse {
    const build = getMuhoBuildInfo();
    const startedAt = this.runtimeInfo?.startedAt ?? Date.now();
    const port = this.runtimeInfo?.port ?? 3721;
    const host = this.runtimeInfo?.host ?? this.host;
    const url = this.runtimeInfo?.url ?? `http://${host}:${port}`;
    return {
      version: build.version,
      commitSha: build.commitSha,
      buildTime: build.buildTime,
      repo: build.repo,
      platform: process.platform,
      arch: process.arch,
      runtimeMode: this.runtimeMode,
      pid: this.runtimeInfo?.pid ?? process.pid,
      startedAt,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
      host,
      port,
      url,
      publicUrl: this.runtimeInfo?.publicUrl ?? this.publicHubUrl ?? null,
      headless: this.headless,
      serverId: this.identity.server_id,
      serverMachineId: this.identity.machine_id,
      serverDisplayName: this.identity.display_name,
      muhoHome: this.muhoHome,
      webDistDir: this.webDistDir ?? null,
      execPath: process.execPath,
      canRestart: true,
      canSelfUpdate: this.updater.getStatus().canSelfUpdate,
    };
  }

  private buildNodeStateFooter(missionId: string, nodeId: string) {
    const node = this.store.getNodeRow(missionId, nodeId);
    const openCards = this.kanban.listCards(missionId).filter((c) => c.status !== 'done').length;
    return {
      mission: missionId,
      node: nodeId,
      parent: node?.parentId ?? null,
      open_cards: openCards,
    };
  }

  private async listMissionTerminals(missionId?: string): Promise<HcTerminal[]> {
    const terms = await this.hc.terminalList({
      all: true,
      ...(missionId ? { labels: { 'muho.mission': missionId } } : {}),
    });
    return Promise.all(terms.map((term) =>
      term.labels['muho.node'] && isAgyArtifactCandidate(term.status)
        ? projectAgyArtifactStatus(this.hc, term)
        : term,
    ));
  }

  private buildMissionSnapshot(
    missionId: string,
    liveTerminals: HcTerminal[] = [],
    options?: { liveQueried?: boolean },
  ) {
    const row = this.store.getMissionRow(missionId);
    if (!row) return null;

    let missionFile: MissionFile | null = null;
    try {
      missionFile = this.store.readMissionYaml(missionId);
    } catch {
      missionFile = null;
    }

    const liveByAddr = new Map(liveTerminals.map((t) => [t.address, t]));
    const liveByNode = new Map<string, HcTerminal>();
    for (const t of liveTerminals) {
      if (t.state === 'live' && t.labels['muho.mission'] === missionId && t.labels['muho.node']) {
        liveByNode.set(t.labels['muho.node'], t);
      }
    }

    const allMsgs = this.delivery.listMessages(missionId, 200);
    const queuedCountByNode = new Map<string, number>();
    for (const m of allMsgs) {
      if (m.status === 'pending' || m.status === 'queued' || m.status === 'delivering') {
        queuedCountByNode.set(m.toNode, (queuedCountByNode.get(m.toNode) ?? 0) + 1);
      }
    }

    const missionNodeOrder = new Map(
      (missionFile?.nodes ?? []).map((n, idx) => [n.id, idx]),
    );
    const missionNodeById = new Map((missionFile?.nodes ?? []).map((n) => [n.id, n]));
    const rawNodeRows = this.store.listNodeRows(missionId);
    const nodeById = new Map(rawNodeRows.map((n) => [n.id, n]));
    const nodeRows = [...rawNodeRows].sort((a, b) => {
      const ia = missionNodeOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const ib = missionNodeOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
    const nodes = nodeRows.map((n) => {
      const exactLive = n.hcAddress ? liveByAddr.get(n.hcAddress) : undefined;
      const labelLive = liveByNode.get(n.id);
      const live = exactLive ?? labelLive;
      const addressMismatch = Boolean(n.hcAddress && !exactLive && labelLive);
      const parsedAgent = n.configJson ? JSON.parse(n.configJson) : null;
      const yamlNode = missionNodeById.get(n.id);
      const isAgentNode = Boolean(parsedAgent?.client ?? n.client);
      const isMachineOffline = n.reconcileState === 'machine_offline' || this.machines.isDisabled(n.hcMachine);
      const shellFallback =
        isAgentNode &&
        !isMachineOffline &&
        isAgentTerminalFallenBackToShell(live, {
          recentLaunchAtMs: this.recentNodeLaunchAt.get(`${missionId}:${n.id}`),
        });
      const terminalFinished = Boolean(live && live.state !== 'live');
      const terminalMissing = Boolean(options?.liveQueried && !live && !isMachineOffline);
      const agentLostReason: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null =
        !isAgentNode || isMachineOffline || n.idleReleasedAt !== null
          ? null
          : shellFallback
            ? 'shell_fallback'
            : terminalFinished
              ? 'terminal_finished'
              : terminalMissing &&
                  (Boolean(n.hcAddress) ||
                    n.reconcileState === 'stopped' ||
                    n.reconcileState === 'missing')
                ? 'terminal_missing'
                : !live && (n.reconcileState === 'stopped' || n.reconcileState === 'missing')
                  ? 'terminal_missing'
                  : null;
      const agentLost = agentLostReason !== null;
      const effectiveReconcileState = isMachineOffline
        ? 'machine_offline'
        : shellFallback || terminalFinished
          ? 'stopped'
          : terminalMissing && n.hcAddress
            ? 'stopped'
            : n.reconcileState;
      const effectiveHcStatus =
        isMachineOffline || shellFallback || terminalFinished || (terminalMissing && n.hcAddress)
          ? null
          : (live?.status?.state ?? n.hcStatus ?? (live ? 'idle' : null));
      // P0-A guard: only grant auto-ack eligibility when live observation matches the bound
      // address, has an explicit live status (not a DB fallback), and already has a committed completionId.
      const hasConsistentLiveDone = Boolean(
        effectiveHcStatus === 'done' &&
          live &&
          live.state === 'live' &&
          !shellFallback &&
          !addressMismatch &&
          live.status?.state === 'done' &&
          n.completionId !== null,
      );
      const completionPending = effectiveHcStatus === 'done' && !hasConsistentLiveDone;
      if (
        completionPending &&
        this.enableBackgroundLoops &&
        live &&
        live.state === 'live' &&
        !shellFallback &&
        !addressMismatch &&
        live.status?.state === 'done' &&
        n.completionId === null
      ) {
        this.scheduleCoalescedSnapshotProbe(live.address);
      }
      const runningApp = detectNodeRunningApp({
        live,
        agentClient: parsedAgent?.client ?? n.client ?? null,
        cmd: yamlNode?.cmd ?? null,
      });
      const agentClient = (parsedAgent?.client ?? n.client ?? null) as HarnessClient | null;
      const isLiveAgent = Boolean(isAgentNode && live?.state === 'live' && !shellFallback);
      const installedHarnessVersion =
        n.hcMachine === 'local' && agentClient
          ? this.harnessUpdater.getCachedInstalledVersion(agentClient)
          : null;
      const latestHarnessVersion =
        n.hcMachine === 'local' && agentClient
          ? this.harnessUpdater.getCachedLatestVersion(agentClient)
          : null;
      const nodeHarnessVersion = n.harnessVersion ?? null;
      const harnessVersionStale = Boolean(
        n.hcMachine === 'local' &&
          isLiveAgent &&
          nodeHarnessVersion &&
          installedHarnessVersion &&
          isNewerSemver(installedHarnessVersion, nodeHarnessVersion),
      );
      return {
        id: n.id,
        name: n.name ?? null,
        missionId: n.missionId,
        parent: n.parentId,
        description: n.description,
        hc: {
          machine: n.hcMachine,
          space: n.hcSpace,
          tag: n.hcTag,
          address: live?.address ?? n.hcAddress,
        },
        workspace: {
          path: n.workspacePath,
          effective_path: n.effectiveWorkspacePath ?? live?.cwd ?? n.workspacePath,
          isolation: n.isolation,
          inherit_from: n.inheritFrom,
        },
        agent: parsedAgent ? { ...parsedAgent, session_id: n.sessionId } : null,
        running_app: runningApp,
        agent_lost: agentLost,
        idle_released_at: n.idleReleasedAt,
        agent_lost_reason: agentLostReason,
        node_role: n.nodeRole ?? 'normal',
        lifecycle: n.lifecycle ?? 'normal',
        ownership: (n.ownership as 'managed' | 'adopted') ?? 'managed',
        permissions: parseNodePermissions(n.permissionsJson) ?? { spawn_machines: 'self' as const },
        interrupt_reason: n.interruptReason ?? null,
        interrupted_at: n.interruptedAt ?? null,
        auto_resume_attempts: n.autoResumeAttempts ?? 0,
        session_id: n.sessionId,
        session_binding_state: n.sessionBindingState,
        binding_version: n.bindingVersion,
        reconcile_state: effectiveReconcileState,
        hc_status: effectiveHcStatus,
        hc_status_detail: shellFallback ? null : (live?.status ?? null),
        hc_live: live?.state === 'live' && !shellFallback,
        last_turn: live?.turn ?? n.lastTurn,
        completion_id: completionPending ? null : (n.completionId ?? null),
        seen_completion_id: n.seenCompletionId ?? null,
        completion_pending: completionPending,
        status_version: this.getNodeStatusVersion(missionId, n.id),
        queued_messages: queuedCountByNode.get(n.id) ?? 0,
        delivery_hold: n.deliveryHold,
        harness_version: nodeHarnessVersion,
        installed_harness_version: installedHarnessVersion,
        latest_harness_version: latestHarnessVersion,
        harness_version_stale: harnessVersionStale,
      };
    });

    const boardSchema = this.kanban.getSchema(missionId);
    const { allCards, requirementsByCardId } = this.loadSnapshotKanbanCards(missionId, boardSchema);
    const messageStatusById = new Map<string, string | undefined>();
    for (const m of allMsgs) {
      messageStatusById.set(m.id, m.status);
    }
    const missingClaimMessageIds: string[] = [];
    for (const req of requirementsByCardId.values()) {
      const msgId = req.claim?.messageId;
      if (msgId && !messageStatusById.has(msgId)) {
        missingClaimMessageIds.push(msgId);
        messageStatusById.set(msgId, undefined);
      }
    }
    if (missingClaimMessageIds.length > 0) {
      const extraRows = this.store.db
        .select({ id: messagesTable.id, status: messagesTable.status })
        .from(messagesTable)
        .where(inArray(messagesTable.id, missingClaimMessageIds))
        .all();
      for (const mr of extraRows) {
        messageStatusById.set(mr.id, mr.status);
      }
    }

    const describeContext = {
      requirementsByCardId,
      nodeById,
      dispatcherNodeId: missionFile
        ? (missionFile.scheduler?.dispatcher_node ?? 'dispatcher')
        : undefined,
      messageStatusById,
    };
    const approvedByCardId = new Map<string, boolean>();
    const cards = allCards.map((card) => {
      const requirement = this.scheduler.review.describe(missionId, card, describeContext);
      approvedByCardId.set(card.id, requirement.approved);
      return { ...card, requirement };
    });
    const inbox = this.subs.listInbox(missionId, { includeResolved: true });
    const events = this.store.listEvents(missionId, 100);
    const sharedFiles = this.sharedSpace.list(missionId);
    const schedulerStatus = this.scheduler.getStatus(missionId, {
      missionFile,
      isMissionActive: row.status === 'active' && row.archivedAt === null,
      nodeRows: rawNodeRows,
      cards: allCards,
      requirementsByCardId,
      messageStatusById,
      approvedByCardId,
    });
    const recoveryConfig = this.recovery.getRecoveryConfig(missionId, missionFile);

    return {
      daemon_instance_id: this.daemonInstanceId,
      mission: {
        id: row.id,
        name: row.name,
        template: missionFile?.mission.template ?? normalizeMissionTemplate(row.template),
        overleaf: missionFile?.mission.overleaf ?? null,
        rootPath: row.rootPath,
        status: row.status,
        background: missionFile?.mission.background ?? '',
        knowledge: missionFile?.mission.knowledge ?? [],
        scheduler: schedulerStatus.config,
        recovery: recoveryConfig,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      schedulerStatus,
      nodes,
      kanban: { schema: boardSchema, cards },
      inbox,
      messages: allMsgs,
      events,
      shared: sharedFiles,
      agentsMd: this.store.readAgentsMd(missionId),
    };
  }

  private loadSnapshotKanbanCards(
    missionId: string,
    boardSchema: KanbanBoardSchema,
  ): {
    allCards: KanbanCard[];
    requirementsByCardId: Map<string, Requirement>;
  } {
    const rows = this.store.db
      .select()
      .from(kanbanCardsTable)
      .where(eq(kanbanCardsTable.missionId, missionId))
      .all();
    const requirementsByCardId = new Map<string, Requirement>();
    const allCards = rows
      .map((row) => {
        const parsed = KanbanCardSchema.parse({
          id: row.id,
          title: row.title,
          status: row.status,
          priority: row.priority,
          assignee_node: row.assigneeNode,
          complexity: row.complexity ?? null,
          t_machine: row.tMachine ?? null,
          t_workspace: row.tWorkspace ?? null,
          depends_on: JSON.parse(row.dependsOnJson || '[]'),
          acceptance_type: row.acceptanceType || 'dispatcher_quick',
          acceptance_criteria: row.acceptanceCriteria ?? null,
          lifecycle: row.lifecycle || 'ephemeral',
          rework_count: row.reworkCount ?? 0,
          fields: JSON.parse(row.fieldsJson || '{}'),
          artifacts: JSON.parse(row.artifactsJson || '[]'),
          version: row.version,
          updated_at: new Date(row.updatedAt).toISOString(),
        });
        const fields = { ...parsed.fields };
        for (const f of boardSchema.fields) {
          if (fields[f.name] === undefined && f.default !== undefined) fields[f.name] = f.default;
        }
        const card = { ...parsed, fields };
        if (row.requirementJson) {
          requirementsByCardId.set(card.id, JSON.parse(row.requirementJson) as Requirement);
        } else {
          // Preserve pre-upgrade card first-observation revision creation & persistence.
          requirementsByCardId.set(card.id, this.kanban.requirements.get(missionId, card.id));
        }
        return card;
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    return { allCards, requirementsByCardId };
  }

  private resolveLocalWorkspacePath(rawPath: string): string {
    const trimmed = rawPath.trim();
    const baseDir = process.cwd() === '/' ? homedir() : process.cwd();
    if (!trimmed || trimmed === '.') return baseDir;
    if (trimmed === '~') return homedir();
    if (trimmed.startsWith('~/')) return join(homedir(), trimmed.slice(2));
    if (!isAbsolute(trimmed)) return resolve(baseDir, trimmed);
    return trimmed;
  }

  private jsonResponseWithCompression(
    acceptEncoding: string | undefined,
    payload: unknown,
    extraHeaders?: Record<string, string>,
  ): Response {
    const json = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      Vary: 'Accept-Encoding',
      ...(extraHeaders ?? {}),
    };
    const gzip = acceptEncoding?.split(',').find((part) => /^\s*gzip\s*(?:;|$)/i.test(part));
    if (json.length >= 2048 && gzip && !/;\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(gzip)) {
      const gz = Bun.gzipSync(Buffer.from(json, 'utf8'));
      headers['Content-Encoding'] = 'gzip';
      return new Response(new Uint8Array(gz), { status: 200, headers });
    }
    return new Response(json, { status: 200, headers });
  }

  private resolveMissionFileScope(missionId: string, rawScope: string): ResolvedScopeRoot {
    const missionRow = this.store.getMissionRow(missionId);
    if (!missionRow) {
      throw new MissionFilesError('not_found', `Mission "${missionId}" not found`);
    }
    const trimmed = rawScope.trim();
    if (trimmed === 'shared') {
      return {
        scope: 'shared',
        machine: 'local',
        rootPath: this.store.missionSharedDir(missionId),
        ensureExists: true,
      };
    }
    if (trimmed.startsWith('node:')) {
      const nodeId = trimmed.slice(5).trim();
      if (!nodeId) {
        throw new MissionFilesError('invalid_path', 'Missing node ID in scope');
      }
      const nodeRow = this.store.getNodeRow(missionId, nodeId);
      if (!nodeRow) {
        throw new MissionFilesError('not_found', `Node "${nodeId}" not found in mission "${missionId}"`);
      }
      const rawRoot = nodeRow.effectiveWorkspacePath ?? nodeRow.workspacePath;
      const rootPath =
        nodeRow.hcMachine === 'local' ? this.resolveLocalWorkspacePath(rawRoot) : rawRoot;
      const scope: MissionFileScope = `node:${nodeRow.id}`;
      return {
        scope,
        machine: nodeRow.hcMachine,
        rootPath,
      };
    }
    throw new MissionFilesError(
      'invalid_path',
      `Invalid scope "${rawScope}" (expected "shared" or "node:<nodeId>")`,
    );
  }

  private async runLocalShellWithTimeout(
    script: string,
    cwd: string,
    timeoutMs: number,
  ): Promise<{ exitCode: number; stdout: string }> {
    if (!existsSync(cwd)) {
      return { exitCode: 1, stdout: '' };
    }
    const proc = Bun.spawn([machineShell('local'), '-c', script], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdout: 'pipe',
      stderr: 'ignore',
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // Ignore kill failures on already-exited processes
      }
    }, timeoutMs);
    try {
      const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      return { exitCode: timedOut ? 124 : exitCode, stdout };
    } catch {
      return { exitCode: 1, stdout: '' };
    } finally {
      clearTimeout(timer);
    }
  }

  private triggerWorkspaceGitFetch(machine: string, cwd: string, manual = false): Promise<void> {
    const key = `${machine}\0${cwd}`;
    const existing = this.gitFetchInflight.get(key);
    if (existing) {
      if (manual) {
        const index = this.gitProbeNormalQueue.findIndex((entry) => entry.fetchKey === key);
        if (index >= 0) this.gitProbeHighQueue.push(this.gitProbeNormalQueue.splice(index, 1)[0]!.start);
      }
      return existing;
    }

    const promise = this.withGitProbeSlot(manual, async () => {
      let succeeded = false;
      try {
        if (machine === 'local') {
          const result = await this.runLocalShellWithTimeout('git fetch --no-tags --quiet', cwd, 10_000);
          succeeded = result.exitCode === 0;
        } else {
          const result = await this.hc.machineExec({
            on: machine,
            cwd,
            argv: ['/bin/sh', '-c', 'GIT_TERMINAL_PROMPT=0 git fetch --no-tags --quiet'],
            timeout: 10,
          });
          succeeded = result.code === 0 && !result.timed_out && !result.signal;
        }
      } catch {
        // Transport failures use the same cooldown as a non-zero git exit.
      } finally {
        const attemptedAt = Date.now();
        this.gitFetchStates.set(key, {
          attemptedAt,
          fetchedAt: succeeded ? attemptedAt : (this.gitFetchStates.get(key)?.fetchedAt ?? null),
          failed: !succeeded,
        });
        this.gitStatusCache.delete(key);
      }
    }, key).finally(() => {
      this.gitFetchInflight.delete(key);
    });

    this.gitFetchInflight.set(key, promise);
    return promise;
  }

  private async withGitProbeSlot<T>(highPriority: boolean, fn: () => Promise<T>, fetchKey?: string): Promise<T> {
    if (this.gitProbeActive < MuhoDaemon.GIT_PROBE_MAX_CONCURRENCY) {
      this.gitProbeActive++;
    } else {
      await new Promise<void>((resolve) => {
        if (highPriority) {
          this.gitProbeHighQueue.push(resolve);
        } else {
          this.gitProbeNormalQueue.push({ start: resolve, fetchKey });
        }
      });
    }
    try {
      return await fn();
    } finally {
      const next = this.gitProbeHighQueue.shift() ?? this.gitProbeNormalQueue.shift()?.start;
      if (next) {
        next();
      } else {
        this.gitProbeActive--;
      }
    }
  }

  private async probeWorkspaceGitSyncStatus(
    machine: string,
    cwd: string,
    options: { forceFetch: boolean; connectedMachines: Set<string> },
  ): Promise<GitWorkspaceSyncStatus> {
    const now = Date.now();
    const key = `${machine}\0${cwd}`;
    if (machine !== 'local' && !options.connectedMachines.has(machine)) {
      this.gitStatusCache.delete(key);
      return parseGitStatusScriptOutput('', undefined, now);
    }

    if (!options.forceFetch) {
      const cached = this.gitStatusCache.get(key);
      if (cached && now - cached.checkedAt < MuhoDaemon.GIT_STATUS_CACHE_TTL_MS) {
        return cached;
      }
    }

    const inflight = this.gitStatusInflight.get(key);
    if (inflight && (!options.forceFetch || inflight.forceFetch)) {
      return inflight.promise;
    }

    // Never wait for a fetch while holding a slot in the same queue.
    const fetch = options.forceFetch
      ? this.triggerWorkspaceGitFetch(machine, cwd, true)
      : Promise.resolve();
    const promise = fetch.then(() => this.withGitProbeSlot(options.forceFetch, async () => {
      if (!options.forceFetch) {
        const cached = this.gitStatusCache.get(key);
        if (cached && Date.now() - cached.checkedAt < MuhoDaemon.GIT_STATUS_CACHE_TTL_MS) {
          return cached;
        }
      }

      const fetchState = this.gitFetchStates.get(key);
      let output = '';
      try {
        if (machine === 'local') {
          const res = await this.runLocalShellWithTimeout(GIT_STATUS_CHECK_SCRIPT, cwd, 8_000);
          output = res.stdout;
        } else {
          const res = await this.hc.machineExec({
            on: machine,
            cwd,
            argv: ['/bin/sh', '-c', GIT_STATUS_CHECK_SCRIPT],
            timeout: 8,
          });
          output = res.stdout ? Buffer.from(res.stdout, 'base64').toString('utf8') : '';
        }
      } catch {
        output = '';
      }

      const checkedNow = Date.now();
      const status = parseGitStatusScriptOutput(output, fetchState, checkedNow);
      if (this.gitFetchStates.get(key) === fetchState) {
        this.gitStatusCache.set(key, status);
      }

      // Opportunistically refresh remote tracking refs in the background (non-blocking, 5-min cooldown)
      if (
        !options.forceFetch &&
        this.enableBackgroundLoops &&
        status.isGit &&
        status.upstream &&
        checkedNow - (this.gitFetchStates.get(key)?.attemptedAt ?? 0) >
          MuhoDaemon.GIT_FETCH_COOLDOWN_MS
      ) {
        void this.triggerWorkspaceGitFetch(machine, cwd);
      }

      return status;
    })).finally(() => {
      if (this.gitStatusInflight.get(key)?.promise === promise) {
        this.gitStatusInflight.delete(key);
      }
    });

    this.gitStatusInflight.set(key, { forceFetch: options.forceFetch, promise });
    return promise;
  }

  private async collectGitSyncStatus(options: {
    missionId?: string;
    forceFetch: boolean;
  }): Promise<{
    byNode: Record<string, GitWorkspaceSyncStatus & { machine: string; workspacePath: string }>;
    byMission: Record<
      string,
      {
        isGit: boolean;
        branch: string | null;
        upstream: string | null;
        ahead: number;
        behind: number;
        fetchedAt: number | null;
        nodeId: string;
      }
    >;
  }> {
    const missionRows = options.missionId
      ? (() => {
          const r = this.store.getMissionRow(options.missionId);
          return r ? [r] : [];
        })()
      : this.store.listVisibleMissions();

    const machines = await this.hc.machineList().catch(() => []);
    const connectedMachines = new Set<string>(['local']);
    for (const m of machines) {
      if (m.state === 'connected') {
        connectedMachines.add(m.name);
      }
    }

    interface NodeWorkspaceRef {
      missionId: string;
      nodeId: string;
      machine: string;
      cwd: string;
      key: string;
    }

    const refs: NodeWorkspaceRef[] = [];
    const uniqueWorkspaces = new Map<string, { machine: string; cwd: string }>();

    for (const m of missionRows) {
      const nodeRows = this.store.listNodeRows(m.id);
      for (const n of nodeRows) {
        const rawPath = (n.effectiveWorkspacePath || n.workspacePath || '').trim();
        if (!rawPath) continue;
        const cwd = n.hcMachine === 'local' ? this.resolveLocalWorkspacePath(rawPath) : rawPath;
        const key = `${n.hcMachine}\0${cwd}`;
        refs.push({
          missionId: m.id,
          nodeId: n.id,
          machine: n.hcMachine,
          cwd,
          key,
        });
        if (!uniqueWorkspaces.has(key)) {
          uniqueWorkspaces.set(key, { machine: n.hcMachine, cwd });
        }
      }
    }

    const statusByKey = new Map<string, GitWorkspaceSyncStatus>();
    await Promise.all(
      Array.from(uniqueWorkspaces.entries()).map(async ([key, target]) => {
        const status = await this.probeWorkspaceGitSyncStatus(target.machine, target.cwd, {
          forceFetch: options.forceFetch,
          connectedMachines,
        });
        statusByKey.set(key, status);
      }),
    );

    const byNode: Record<
      string,
      GitWorkspaceSyncStatus & { machine: string; workspacePath: string }
    > = {};
    const byMission: Record<
      string,
      {
        isGit: boolean;
        branch: string | null;
        upstream: string | null;
        ahead: number;
        behind: number;
        fetchedAt: number | null;
        nodeId: string;
      }
    > = {};

    for (const ref of refs) {
      const st = statusByKey.get(ref.key);
      if (!st?.isGit) continue;
      const nodeKey = `${ref.missionId}:${ref.nodeId}`;
      byNode[nodeKey] = {
        ...st,
        machine: ref.machine,
        workspacePath: ref.cwd,
      };
      const prev = byMission[ref.missionId];
      const shouldReplace =
        !prev ||
        st.behind > prev.behind ||
        (st.behind === prev.behind && st.ahead > prev.ahead) ||
        (st.behind === prev.behind &&
          st.ahead === prev.ahead &&
          ref.machine === 'local' &&
          byNode[`${ref.missionId}:${prev.nodeId}`]?.machine !== 'local');
      if (shouldReplace) {
        byMission[ref.missionId] = {
          isGit: st.isGit,
          branch: st.branch,
          upstream: st.upstream,
          ahead: st.ahead,
          behind: st.behind,
          fetchedAt: st.fetchedAt,
          nodeId: ref.nodeId,
        };
      }
    }

    return { byNode, byMission };
  }

  private discoverHerdrSpaces(terminals: HcTerminal[]): Array<{ id: string; name: string }> {
    // Prefer currently live Herdr App spaces over historical finished ones when deduplicating by name
    const sorted = [...terminals].sort((a, b) => {
      const aLive = a.state === 'live' ? 0 : 1;
      const bLive = b.state === 'live' ? 0 : 1;
      return aLive - bLive;
    });
    const byName = new Map<string, string>();
    for (const t of sorted) {
      const spId = t.labels?.['herdr.space'];
      if (!spId) continue;
      const where = t.labels?.where ?? '';
      const parsedName = where.includes(' / ') ? where.split(' / ')[0]?.trim() : '';
      const name = parsedName || t.labels?.['muho.space'] || spId;
      if (!byName.has(name)) {
        byName.set(name, spId);
      }
    }
    return Array.from(byName.entries())
      .map(([name, id]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private parseHcTerminalView(t: HcTerminal) {
    const machine = t.address.includes('/') ? t.address.slice(0, t.address.indexOf('/')) : 'local';
    const where = t.labels?.where ?? '';
    let whereSpace = '';
    let whereTag = '';
    if (where.includes(' / ')) {
      const idx = where.indexOf(' / ');
      whereSpace = where.slice(0, idx).trim();
      whereTag = where.slice(idx + 3).trim();
    } else if (where.trim()) {
      whereTag = where.trim();
    }
    const herdrSpaceId = t.labels?.['herdr.space'] ?? null;
    const herdrSpaceName = whereSpace || t.labels?.['muho.space'] || herdrSpaceId || null;
    const herdrTag = whereTag || t.labels?.['muho.tag'] || t.name || null;
    const managedMission = t.labels?.['muho.mission'] ?? null;
    const managedNode = t.labels?.['muho.node'] ?? null;
    const effectiveCwd = t.foreground?.cwd?.trim() || t.cwd;
    const detectedClient = this.detectHarnessClient(t);
    return {
      address: t.address,
      machine,
      name: t.name,
      title: t.title ?? null,
      cwd: t.cwd,
      effectiveCwd,
      foreground: t.foreground ?? null,
      detectedClient,
      state: t.state,
      status: t.status?.state ?? null,
      statusDetail: t.status ?? null,
      argv: t.argv ?? [],
      pid: t.pid ?? null,
      where: where || null,
      herdrSpaceId,
      herdrSpaceName,
      herdrTag,
      herdrTab: t.labels?.['herdr.tab'] ?? null,
      managedBy: managedMission ? { missionId: managedMission, nodeId: managedNode } : null,
      ownership: t.labels?.['muho.ownership'] ?? (managedMission ? 'managed' : null),
    };
  }

  private detectHarnessClient(t: HcTerminal): HarnessClient | null {
    const matchToken = (raw: string | null | undefined): HarnessClient | null => {
      const alias = resolveHarnessClientAlias(raw);
      if (alias) return alias;
      if (raw && /(?:^|[\\/])\.minimax-code[\\/]releases[\\/][^\\/]+[\\/]\.mcode-launcher(?:\.(?:exe|cmd|bat))?$/i.test(raw.trim())) {
        return 'mcode';
      }
      return null;
    };

    const fromStatus = matchToken(t.status?.app);
    if (fromStatus) return fromStatus;

    const fromFgName = matchToken(t.foreground?.name);
    if (fromFgName) return fromFgName;

    for (const token of (t.foreground?.argv ?? []).slice(0, 2)) {
      const matched = matchToken(token);
      if (matched) return matched;
    }

    for (const token of (t.argv ?? []).slice(0, 2)) {
      const matched = matchToken(token);
      if (matched) return matched;
    }

    return null;
  }

  private nodeEnvFilePath(missionId: string, nodeId: string): string {
    return join(this.muhoHome, 'node-env', missionId, `${nodeId}.env`);
  }

  private async stageAdoptedNodeEnv(
    missionId: string,
    nodeId: string,
    machine: string,
  ): Promise<string | null> {
    const nodeRow = this.store.getNodeRow(missionId, nodeId);
    const nodeToken = this.auth.issueNodeToken(missionId, nodeId, nodeRow?.tokenGeneration ?? 1);
    const route = await this.tunnelManager.ensureRoute(machine).catch(() => ({
      hubUrl: this.runtimeInfo?.url,
      hubSock: undefined as string | undefined,
    }));
    const lines = [
      `MUHO_MISSION=${missionId}`,
      `MUHO_NODE=${nodeId}`,
      `MUHO_NODE_TOKEN=${nodeToken}`,
    ];
    if (route.hubSock) {
      lines.push(`MUHO_HUB_SOCK=${route.hubSock}`);
    } else if (route.hubUrl ?? this.runtimeInfo?.url) {
      lines.push(`MUHO_HUB_URL=${route.hubUrl ?? this.runtimeInfo?.url}`);
    }
    const content = `${lines.join('\n')}\n`;

    const localPath = this.nodeEnvFilePath(missionId, nodeId);
    writeAtomicFile(localPath, content, { mode: 0o600 });

    if (machine !== 'local') {
      try {
        const homeRes = await this.hc.machineExec({
          on: machine,
          argv: ['/bin/sh', '-c', 'printf "%s" "$HOME"'],
          timeout: 10,
        });
        const remoteHome = Buffer.from(homeRes.stdout, 'base64').toString('utf8').trim();
        if (homeRes.code === 0 && remoteHome) {
          const remotePath = `${remoteHome}/.muho/node-env/${missionId}/${nodeId}.env`;
          const b64 = Buffer.from(content, 'utf8').toString('base64');
          // Write atomically under umask 077 so MUHO_NODE_TOKEN is never world-readable (no 0644->0600 TOCTOU)
          const writeRes = await this.hc.machineExec({
            on: machine,
            argv: [
              '/bin/sh',
              '-c',
              'umask 077 && dir="$(dirname "$1")" && mkdir -p "$dir" && tmp="$1.tmp.$$" && printf "%s" "$2" | base64 -d > "$tmp" 2>/dev/null || printf "%s" "$2" | base64 -D > "$tmp" && mv "$tmp" "$1"',
              '--',
              remotePath,
              b64,
            ],
            timeout: 10,
          });
          if (writeRes.code === 0) {
            return remotePath;
          }
          // Fallback to hc.fileWrite + chmod if base64 isn't available on minimal remote host
          await this.hc.fileWrite({
            on: machine,
            path: remotePath,
            data: content,
          });
          await this.hc
            .machineExec({
              on: machine,
              argv: ['/bin/sh', '-c', 'chmod 600 "$1"', '--', remotePath],
              timeout: 10,
            })
            .catch(() => {});
          return remotePath;
        }
      } catch {
        // Best-effort remote node-env staging
      }
    }
    return localPath;
  }

  private cleanupNodeEnvFile(missionId: string, nodeId?: string): void {
    try {
      if (nodeId) {
        rmSync(this.nodeEnvFilePath(missionId, nodeId), { force: true });
      } else {
        rmSync(join(this.muhoHome, 'node-env', missionId), { recursive: true, force: true });
      }
    } catch {
      // Best-effort cleanup
    }
  }

  private suggestAdoptedNodeId(
    term: ReturnType<MuhoDaemon['parseHcTerminalView']>,
    takenIds: Set<string>,
  ): string {
    const sanitizeCandidate = (raw?: string | null): string | null => {
      if (!raw) return null;
      const tokens = raw
        .trim()
        .split(/\s+/)
        .filter((t) => t && !t.startsWith('-'));
      if (tokens.length === 0) return null;
      const firstBase = tokens[0]?.split('/').pop() ?? '';
      if (
        tokens.length === 1 &&
        (/^(zsh|bash|sh|fish|node|bun|python3?)$/i.test(firstBase) ||
          resolveHarnessClientAlias(firstBase) !== null)
      ) {
        return null;
      }
      return tokens.join('_');
    };
    const cwdName = term.cwd ? term.cwd.split(/[\\/]/).filter(Boolean).pop() : null;
    const candidates = [
      term.herdrTag,
      sanitizeCandidate(term.name),
      cwdName && term.detectedClient ? `${cwdName}-${term.detectedClient}` : cwdName,
      term.detectedClient,
      `term_${term.address.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    ];
    let base = '';
    for (const c of candidates) {
      if (!c) continue;
      const cleaned = c
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 36);
      if (cleaned && /^[a-zA-Z0-9_-]+$/.test(cleaned)) {
        base = cleaned;
        break;
      }
    }
    if (!base) {
      base = `term_${term.address.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    }
    if (!takenIds.has(base)) return base;
    let idx = 2;
    while (takenIds.has(`${base}_${idx}`)) {
      idx += 1;
    }
    return `${base}_${idx}`;
  }

  private get activeHerdrSync(): HerdrSpaceSyncService | undefined {
    return this.syncHerdrApp ? this.herdrSync : undefined;
  }

  private async getHerdrSpaceMap(): Promise<Record<string, string>> {
    if (!this.syncHerdrApp) {
      return {};
    }
    const [terminals, docSpaces] = await Promise.all([
      this.hc.terminalList({ all: true }).catch(() => []),
      this.herdrSync.discoverSpacesFromDoc('local').catch(() => []),
    ]);
    const spaces = this.discoverHerdrSpaces(terminals);
    const map: Record<string, string> = {};
    for (const sp of docSpaces) {
      map[sp.name] = sp.id;
      map[sp.id] = sp.id;
    }
    for (const sp of spaces) {
      if (!map[sp.name]) map[sp.name] = sp.id;
      map[sp.id] = sp.id;
    }
    return map;
  }

  private async backfillManagedTerminalsToHerdr(terminals: HcTerminal[]): Promise<void> {
    if (!this.syncHerdrApp) return;
    const herdrSpaceByName = await this.getHerdrSpaceMap();
    for (const t of terminals) {
      if (t.state !== 'live') continue;
      if (t.labels['muho.managed'] !== '1') continue;
      if (t.labels['muho.ownership'] === 'adopted') continue;

      const machine = t.address.includes('/')
        ? t.address.slice(0, t.address.indexOf('/'))
        : 'local';
      const isOperator = t.labels['muho.role'] === 'operator';
      const opId = t.labels['muho.operator_id'];
      const opRow = opId ? this.store.getOperatorSession(opId) : null;
      const spaceName = isOperator
        ? 'Muho 总控台'
        : t.labels['muho.space'] || t.labels['muho.mission'] || 'muho';
      const nodeId = t.labels['muho.node'] || opId || t.address;
      const tag = t.labels['muho.tag'] || nodeId;
      const tabName = isOperator
        ? (opRow?.title ?? tag)
        : tag !== nodeId
          ? `${tag}:${nodeId}`
          : nodeId;
      const synced = await this.herdrSync
        .syncTerminalToHerdrSpace({
          machine,
          spaceName,
          existingSpaceId: herdrSpaceByName[spaceName],
          tabName,
          cwd: t.cwd || this.muhoHome,
          address: t.address,
        })
        .catch(() => null);
      if (synced && machine === 'local') {
        herdrSpaceByName[spaceName] = synced.spaceId;
      }
    }
  }

  /**
   * Ensures the Mission's resident `dispatcher_node` exists in `mission.yaml`/SQLite
   * and has a live `hc` terminal when `scheduler.enabled === true` (ADR-0007 D3).
   */
  private async ensureDispatcherNode(
    missionId: string,
    opts?: { client?: HarnessClient; model?: string; effort?: EffortLevel },
  ): Promise<{ created: boolean; spawned: boolean; nodeId: string }> {
    const missionRow = this.store.getMissionRow(missionId);
    if (!missionRow) {
      return { created: false, spawned: false, nodeId: 'dispatcher' };
    }
    const sched = this.scheduler.getSchedulerConfig(missionId);
    const dispatcherId = sched.dispatcher_node?.trim() || 'dispatcher';
    const current = this.store.readMissionYaml(missionId);
    let dispatcherCfg = current.nodes.find((n) => n.id === dispatcherId);
    let created = false;

    if (!dispatcherCfg) {
      const globalDefaults = this.modelCatalog.getDispatcherDefaults();
      const existingAgentClient = current.nodes.find((n) => n.agent?.client)?.agent?.client;
      const client: HarnessClient =
        opts?.client ?? globalDefaults.client ?? existingAgentClient ?? 'codex';
      // Only inherit globalDefaults.model/effort when targeting the same Harness client
      const inheritGlobalModel = !opts?.client || opts.client === globalDefaults.client;
      const resolvedModel =
        opts?.model?.trim() || (inheritGlobalModel ? globalDefaults.model : undefined);
      const resolvedEffort =
        opts?.effort ?? (inheritGlobalModel ? globalDefaults.effort : undefined);
      const defaultSpace = current.nodes[0]?.hc.space ?? missionId;

      dispatcherCfg = NodeConfigSchema.parse({
        id: dispatcherId,
        description: 'Mission 常驻看板调度与验收节点',
        parent: null,
        node_role: 'dispatcher',
        lifecycle: 'normal',
        hc: {
          machine: 'local',
          space: defaultSpace,
          tag: dispatcherId,
          address: null,
        },
        workspace: {
          path: missionRow.rootPath,
          isolation: 'none',
        },
        agent: {
          client,
          session_id: null,
          role: 'Mission 常驻看板调度员：仅派发 Server 核准的当前版需求。复用节点用 muho kanban dispatch ID --revision REV --to NODE，新建用 muho delegate 加 --card ID --revision REV，Server 负责认领与投递，并协调验收与返工闭环。',
          config:
            resolvedModel || resolvedEffort
              ? {
                  ...(resolvedModel ? { model: resolvedModel } : {}),
                  ...(resolvedEffort ? { effort: resolvedEffort } : {}),
                }
              : undefined,
        },
      });

      this.store.addNodeToMission(missionId, dispatcherCfg);
      this.store.appendEvent({
        missionId,
        actorNode: 'system:scheduler',
        targetNode: dispatcherId,
        kind: 'node.added',
        payload: {
          machine: dispatcherCfg.hc.machine,
          parent: null,
          node_role: 'dispatcher',
          agent: client,
          auto_created: true,
        },
      });
      created = true;
    }

    let spawned = false;
    try {
      const herdrSpaceByName = await this.getHerdrSpaceMap();
      const rec = await reconcileMission({
        missionId,
        desiredNodes: [dispatcherCfg],
        hc: this.hc,
        respawnStopped: true,
        herdrSpaceByName,
        herdrSync: this.activeHerdrSync,
        resolveLaunch: (ctx) => this.buildLaunchForNode(ctx),
      });
      const dispatcherHarnessVersion =
        dispatcherCfg.hc.machine === 'local' && dispatcherCfg.agent
          ? await this.harnessUpdater
              .getInstalledVersion(dispatcherCfg.agent.client)
              .catch(() => null)
          : null;
      for (const entry of rec.after) {
        if (entry.nodeId !== dispatcherId) continue;
        const updatedNode = rec.updatedNodes.find((n) => n.id === dispatcherId);
        const resolvedAddr = updatedNode?.hc.address ?? entry.hcAddress;
        this.store.patchNodeRuntime(missionId, dispatcherId, {
          address: resolvedAddr,
          effectiveWorkspacePath: rec.effectiveWorkspaces[dispatcherId],
          reconcileState: entry.state,
          ...(dispatcherHarnessVersion ? { harnessVersion: dispatcherHarnessVersion } : {}),
        });
        if (resolvedAddr) {
          this.terminalAddrToNode.set(resolvedAddr, { missionId, nodeId: dispatcherId });
        }
      }
      spawned = rec.applied.some(
        (a) => a.nodeId === dispatcherId && (a.action === 'spawn' || a.action === 'resume'),
      );
      if (spawned) {
        const address = this.store.getNodeRow(missionId, dispatcherId)?.hcAddress;
        if (address) this.scheduleStartupTrustProbe({ kind: 'node', missionId, nodeId: dispatcherId }, address);
      }
    } catch {
      // Keep the declared dispatcher node in mission.yaml even if hc spawn fails transiently;
      // the node remains visible in topology so the user can retry via Reconcile.
    }

    if (created || spawned) {
      this.broadcastMissionEvent(missionId, {
        type: 'node.added',
        nodeId: dispatcherId,
      });
    }
    return { created, spawned, nodeId: dispatcherId };
  }

  /**
   * Backfills `harness_version` once for already-live local Agent Nodes & SuperAgent that predate
   * version tracking (or were launched before initial local binary probe completed), never
   * overwriting an already recorded version.
   */
  private async backfillMissingHarnessVersions(
    versions: Partial<Record<HarnessClient, string>>,
  ): Promise<void> {
    if (Object.keys(versions).length === 0) return;
    const allLive = await this.hc.terminalList({ all: true }).catch(() => null);
    const liveByAddr = new Map<string, HcTerminal>();
    if (allLive) {
      for (const t of allLive) {
        if (t.state === 'live') liveByAddr.set(t.address, t);
      }
    }

    for (const mission of this.store.listMissions()) {
      for (const n of this.store.listNodeRows(mission.id)) {
        if (n.hcMachine !== 'local' || !n.client || n.harnessVersion) continue;
        const ver = versions[n.client as HarnessClient];
        if (!ver) continue;
        const isLive = allLive
          ? Boolean(n.hcAddress && liveByAddr.has(n.hcAddress))
          : Boolean(n.hcAddress && n.reconcileState === 'synced');
        if (isLive) {
          this.store.patchNodeRuntime(mission.id, n.id, { harnessVersion: ver });
        }
      }
    }

    const saRow = this.store.getOperatorSession(SUPERAGENT_OPERATOR_ID);
    if (saRow && saRow.client !== 'terminal' && !saRow.harnessVersion) {
      const ver = versions[saRow.client as HarnessClient];
      const isLive = allLive
        ? Boolean(saRow.hcAddress && liveByAddr.has(saRow.hcAddress))
        : Boolean(saRow.hcAddress && saRow.hcStatus !== 'stopped');
      if (ver && isLive) {
        this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, { harnessVersion: ver });
      }
    }
  }

  /**
   * Aggregates live local Agent Node counts and stale-version nodes (including SuperAgent) per
   * HarnessClient so Settings UI can surface which running terminals need a seamless resume/refresh.
   */
  private async collectLocalHarnessRuntimeInfo(): Promise<
    Partial<Record<HarnessClient, { runningNodeCount: number; staleNodes: StaleHarnessNodeRef[] }>>
  > {
    const out = Object.fromEntries(
      HARNESS_CLIENT_IDS.map((client) => [
        client,
        { runningNodeCount: 0, staleNodes: [] as StaleHarnessNodeRef[] },
      ]),
    ) as unknown as Record<
      HarnessClient,
      { runningNodeCount: number; staleNodes: StaleHarnessNodeRef[] }
    >;

    const allTerms = await this.hc.terminalList({ all: true }).catch(() => null);
    const liveByAddr = new Map<string, HcTerminal>();
    if (allTerms) {
      for (const t of allTerms) {
        if (t.state === 'live') liveByAddr.set(t.address, t);
      }
    }

    for (const mission of this.store.listMissions()) {
      for (const n of this.store.listNodeRows(mission.id)) {
        if (n.hcMachine !== 'local' || !n.client) continue;
        const client = n.client as HarnessClient;
        if (!HARNESS_CLIENTS.includes(client)) continue;

        const live = n.hcAddress ? liveByAddr.get(n.hcAddress) : undefined;
        const shellFallback =
          live &&
          isAgentTerminalFallenBackToShell(live, {
            recentLaunchAtMs: this.recentNodeLaunchAt.get(`${mission.id}:${n.id}`),
          });
        const isLive = allTerms
          ? Boolean(live && live.state === 'live' && !shellFallback)
          : Boolean(n.hcAddress && n.reconcileState === 'synced');
        if (!isLive) continue;

        out[client].runningNodeCount += 1;
        const installedVersion = this.harnessUpdater.getCachedInstalledVersion(client);
        const runningVersion = n.harnessVersion ?? null;
        if (
          runningVersion &&
          installedVersion &&
          isNewerSemver(installedVersion, runningVersion)
        ) {
          out[client].staleNodes.push({
            kind: 'node',
            missionId: mission.id,
            missionName: mission.name,
            nodeId: n.id,
            nodeName: n.name?.trim() || n.id,
            client,
            runningVersion,
            installedVersion,
            status: live?.status?.state ?? n.hcStatus ?? 'idle',
          });
        }
      }
    }

    const saState = await this.superagent
      .getRuntimeState(this.recentOperatorLaunchAt.get(SUPERAGENT_OPERATOR_ID))
      .catch(() => null);
    if (
      saState &&
      saState.hc_status !== 'stopped' &&
      !saState.agent_lost &&
      HARNESS_CLIENTS.includes(saState.client)
    ) {
      out[saState.client].runningNodeCount += 1;
      if (
        saState.harness_version_stale &&
        saState.harness_version &&
        saState.installed_harness_version
      ) {
        out[saState.client].staleNodes.push({
          kind: 'superagent',
          missionId: null,
          missionName: null,
          nodeId: SUPERAGENT_OPERATOR_ID,
          nodeName: 'SuperAgent 总控',
          client: saState.client,
          runningVersion: saState.harness_version,
          installedVersion: saState.installed_harness_version,
          status: saState.hc_status,
        });
      }
    }

    return out;
  }

  /**
   * Cleanly restarts or resumes a managed node terminal:
   * - Terminates the previous live managed PTY (if any) so we never leak duplicate terminals
   * - Uses fresh `spawn` when `forceFresh` is true (e.g. cross-Harness switch) or `session_id` is null
   * - Re-runs adapter `buildLaunchForNode` so updated Harness/model/effort and hooks take effect immediately
   */
  private async restartOrResumeNode(
    missionId: string,
    nodeId: string,
    options?: NodeRestartOptions,
  ): Promise<{ address: string; action: 'spawn' | 'resume'; sessionId: string | null }> {
    return this.bindings.exclusive(missionId, nodeId, () =>
      this.replaceNodeTerminal(missionId, nodeId, options));
  }

  private async replaceNodeTerminal(
    missionId: string,
    nodeId: string,
    options?: NodeRestartOptions,
  ) {
    const nodeRow = this.store.getNodeRow(missionId, nodeId);
    if (!nodeRow) {
      throw new Error(`Node "${nodeId}" not found`);
    }
    const missionFile = this.store.readMissionYaml(missionId);
    const nodeCfg = missionFile.nodes.find((n) => n.id === nodeId);
    if (!nodeCfg) {
      throw new Error(`Node "${nodeId}" not in mission.yaml`);
    }

    const explicit = options?.sessionId !== undefined;
    if (explicit && (!nodeCfg.agent || options.bindingVersion !== nodeRow.bindingVersion)) {
      throw new SessionConflict('The session changed. Refresh the node and retry.');
    }
    // Prepare the target before stopping the current terminal, including on a change of repo.
    const inheritedFrom = nodeCfg.workspace.inherit_from;
    const source = inheritedFrom ? this.store.getNodeRow(missionId, inheritedFrom) : undefined;
    const resolvedCwd = await this.prepareLaunchWorkspace(
      missionId,
      nodeCfg,
      source?.effectiveWorkspacePath ?? source?.workspacePath,
    );
    const prevAddress = nodeRow.hcAddress;
    // A missing ID can mean an empty /new. Never substitute the newest workspace log.
    const effectiveSessionId = options?.forceFresh ? null : options?.sessionId ?? nodeRow.sessionId;
    const selectedPath = nodeCfg.agent && !options?.forceFresh
      ? await this.bindings.checkTarget(nodeRow, effectiveSessionId, explicit)
      : null;

    const effectiveNodeCfg: NodeConfig =
      nodeCfg.agent && effectiveSessionId !== nodeCfg.agent.session_id
        ? {
            ...nodeCfg,
            agent: {
              ...nodeCfg.agent,
              session_id: effectiveSessionId,
            },
          }
        : nodeCfg;

    const action: 'spawn' | 'resume' =
      effectiveNodeCfg.agent && effectiveSessionId ? 'resume' : 'spawn';
    const launch = await this.buildPreparedLaunch({
      missionId,
      node: effectiveNodeCfg,
      action,
      effectiveWorkspacePath: resolvedCwd,
    });
    const parentRow = nodeCfg.parent
      ? (this.store.getNodeRow(missionId, nodeCfg.parent) ?? null)
      : null;
    const parentIsLive =
      parentRow !== null &&
      (parentRow.reconcileState === 'synced' || parentRow.reconcileState === 'drifted');
    const hcParent = parentIsLive
      ? resolveHcParentForTargetMachine({
          targetMachine: nodeCfg.hc.machine,
          parentMachine: parentRow.hcMachine,
          parentAddress: parentRow.hcAddress,
        })
      : undefined;
    const herdrSpaceByName = await this.getHerdrSpaceMap();
    if (nodeCfg.agent) {
      this.bindings.beginLaunch(nodeRow, launch.env.MUHO_LAUNCH_ID);
      if (nodeRow.hcAddress) this.cancelStartupTrustProbe(nodeRow.hcAddress);
      const starting = this.store.getNodeRow(missionId, nodeId)!;
      try {
        if (options?.forceFresh) this.bindings.clear(starting);
        else if (explicit && effectiveSessionId) this.bindings.select(starting, effectiveSessionId, selectedPath);
      } catch (error) {
        this.bindings.failedLaunch(nodeRow, launch.env.MUHO_LAUNCH_ID);
        throw error;
      }
    }
    // Kill old live managed PTY (or stale bare-shell fallback PTY on adopted Agent Nodes) before launching replacement
    if (nodeRow.hcAddress && !nodeRow.idleReleasedAt) {
      if (nodeCfg.ownership !== 'adopted' || options?.killStaleTerminal) {
        await this.killAndCleanManagedTerminal(nodeRow.hcAddress);
      } else {
        await stripMuhoLabels(this.hc, nodeRow.hcAddress).catch(() => {});
      }
      this.terminalAddrToNode.delete(nodeRow.hcAddress);
    }

    const spawned = await this.hc.terminalRun({
      on: nodeCfg.hc.machine !== 'local' ? nodeCfg.hc.machine : undefined,
      cwd: launch.cwd,
      argv: launch.argv,
      line: launch.line,
      env: launch.env,
      labels: buildManagedLabels(missionId, nodeCfg, {
        herdrSpaceId: herdrSpaceByName[nodeCfg.hc.space],
      }),
      parent: hcParent,
      no_notify: true,
      outlive_parent: true,
      keep: true,
      display: launch.display,
    }).catch((error) => {
      if (nodeCfg.agent) this.bindings.failedLaunch(nodeRow, launch.env.MUHO_LAUNCH_ID);
      throw error;
    });
    if (this.syncHerdrApp && nodeCfg.ownership !== 'adopted') {
      const tabName =
        nodeCfg.hc.tag && nodeCfg.hc.tag !== nodeCfg.id
          ? `${nodeCfg.hc.tag}:${nodeCfg.id}`
          : nodeCfg.id;
      await this.herdrSync
        .syncTerminalToHerdrSpace({
          machine: nodeCfg.hc.machine,
          spaceName: nodeCfg.hc.space,
          existingSpaceId: herdrSpaceByName[nodeCfg.hc.space],
          tabName,
          cwd: launch.cwd,
          address: spawned.address,
          previousAddress: prevAddress,
        })
        .catch(() => {});
    }
    const launchedHarnessVersion =
      nodeCfg.hc.machine === 'local' && nodeCfg.agent
        ? await this.harnessUpdater.getInstalledVersion(nodeCfg.agent.client).catch(() => null)
        : null;
    const current = this.store.getNodeRow(missionId, nodeId);
    if (!current || (nodeCfg.agent && current.sessionLaunchId !== launch.env.MUHO_LAUNCH_ID)) {
      await this.killAndCleanManagedTerminal(spawned.address);
      throw new SessionConflict('Launch superseded.');
    }
    if (nodeRow.client === 'mcode' && nodeRow.sessionLaunchId && nodeCfg.ownership !== 'adopted') {
      void this.retireMcodeShim(missionId, nodeId, nodeRow.hcMachine, nodeRow.sessionLaunchId);
    }
    const repairYaml = nodeCfg.agent && !current.sessionYamlPending && current.sessionId !== nodeCfg.agent.session_id;
    const isNewExecution = Boolean(options?.forceFresh || action === 'spawn');
    this.store.patchNodeRuntime(missionId, nodeId, {
      address: spawned.address,
      effectiveWorkspacePath: launch.cwd,
      reconcileState: 'synced',
      hcStatus: spawned.status?.state ?? 'idle',
      interruptReason: null,
      interruptedAt: null,
      autoResumeAttempts: 0,
      ...(launchedHarnessVersion ? { harnessVersion: launchedHarnessVersion } : {}),
      ...(repairYaml ? { sessionId: current.sessionId } : {}),
      ...(isNewExecution ? { lastTurn: 0 } : {}),
      ...(isNewExecution ? { completionIntent: { type: 'clear' } } : {}),
    });
    this.bumpNodeStatusVersion(missionId, nodeId);
    this.intentionallyKilledAddresses.delete(spawned.address);
    this.terminalAddrToNode.set(spawned.address, { missionId, nodeId });
    this.recentNodeLaunchAt.set(`${missionId}:${nodeId}`, Date.now());
    if (nodeCfg.agent) {
      this.scheduleStartupTrustProbe({ kind: 'node', missionId, nodeId }, spawned.address);
    }
    this.subs.autoResolveNodeStateItems({
      missionId,
      nodeId,
      reason: `Auto-resolved: node ${action === 'resume' ? 'resumed' : 'restarted'}`,
      kinds: ['blocked_dialog', 'error'],
    });
    if (options?.resetCircuit !== false) {
      this.recoveryCircuitState.delete(`node:${missionId}:${nodeId}`);
    }
    return { address: spawned.address, action, sessionId: current.sessionId };
  }

  private idleReleasedNodes(missionId: string): Set<string> {
    return new Set(this.store.listNodeRows(missionId)
      .filter((row) => row.idleReleasedAt !== null)
      .map((row) => row.id));
  }

  private hasPendingAgentWork(missionId: string, nodeId: string): boolean {
    return !!this.dbHandle.sqlite.query(`
      SELECT 1 FROM messages WHERE mission_id = ?1 AND to_node = ?2
        AND status IN ('pending', 'queued', 'delivering', 'unconfirmed')
      UNION ALL SELECT 1 FROM inbox_items WHERE mission_id = ?1 AND node_id = ?2 AND status = 'open'
      UNION ALL SELECT 1 FROM kanban_cards WHERE mission_id = ?1 AND assignee_node = ?2 AND status = 'running'
      LIMIT 1
    `).get(missionId, nodeId);
  }

  private idleCandidate(row: ReturnType<MissionStore['listAllNodeRows']>[number]): boolean {
    const client = resolveHarnessClientAlias(row.client);
    if (!client || client !== row.client) return false;
    const { emitsOsc7501, supportsResume } = getHarnessAdapter(client).capabilities;
    return Boolean(
      row.hcAddress && row.sessionId && row.ownership === 'managed' &&
      emitsOsc7501 && supportsResume && row.nodeRole !== 'dispatcher' &&
      row.reconcileState === 'synced' && !row.deliveryHold && !row.interruptReason &&
      (!row.sessionBindingState || row.sessionBindingState === 'confirmed') &&
      (row.hcStatus === 'idle' || row.hcStatus === 'done') &&
      !this.terminalSocketsByNode.has(`${row.missionId}:${row.id}`) &&
      this.store.isMissionActive(row.missionId),
    );
  }

  /** Only count observed, detached idle time. Never infer inactivity from process age. */
  async sweepIdleAgents(now = Date.now()): Promise<void> {
    const candidates = this.store.listAllNodeRows().filter(
      (row) => this.idleCandidate(row) && !this.bindings.isChanging(row.missionId, row.id),
    );
    const addresses = new Set(candidates.map((row) => row.hcAddress));
    for (const address of this.idleAgents.keys()) {
      if (!addresses.has(address)) this.idleAgents.delete(address);
    }
    if (!candidates.length) return;
    const terminals = await this.hc.terminalList({ labels: { 'muho.managed': '1' } }).catch(() => []);
    const liveByAddress = new Map(terminals.map((term) => [term.address, term]));
    for (const row of candidates) {
      const { missionId, id: nodeId, hcAddress: address, sessionId } = row;
      if (!address || !sessionId) continue;
      const key = `${missionId}:${nodeId}`;
      const eligible = (term?: HcTerminal) =>
        term?.state === 'live' && term.address === address &&
        term.labels['muho.managed'] === '1' && term.labels['muho.mission'] === missionId &&
        term.labels['muho.node'] === nodeId && term.labels['muho.ownership'] !== 'adopted' &&
        (term.status?.state === 'idle' || term.status?.state === 'done') &&
        resolveHarnessClientAlias(term.status.app) === row.client &&
        !this.terminalSocketsByNode.has(key) && !this.nodeRecoveryInflight.has(key) &&
        !this.hcEventLocks.has(address);
      const term = liveByAddress.get(address);
      if (!term || !eligible(term)) {
        this.idleAgents.delete(address);
        continue;
      }
      const idle = this.idleAgents.get(address);
      if (!idle || idle.turn !== term.turn || idle.binding !== row.bindingVersion) {
        this.idleAgents.set(address, { since: now, turn: term.turn, binding: row.bindingVersion });
        continue;
      }
      if (now - idle.since < 2 * 60 * 60 * 1000 || this.idleReleases.has(key)) continue;
      const release = this.bindings.exclusive(missionId, nodeId, async () => {
        // Require an exact native resume target even for pre-binding-migration nodes.
        const scheduler = this.store.readMissionYaml(missionId).scheduler;
        if (scheduler?.enabled && (scheduler.dispatcher_node ?? 'dispatcher') === nodeId) return;
        if (this.hasPendingAgentWork(missionId, nodeId)) return;
        await this.bindings.checkTarget(row, sessionId, true);
        const fresh = await this.hc.terminalGet(address);
        const current = this.store.getNodeRow(missionId, nodeId);
        if (!current || !this.idleCandidate(current) || current.sessionBindingState !== row.sessionBindingState) return;
        if (this.idleAgents.get(address) !== idle || !eligible(fresh) || fresh.turn !== idle.turn) return;
        if (this.hasPendingAgentWork(missionId, nodeId)) return;
        this.bindings.sealTerminal(row);
        this.markAddressIntentionallyKilled(address);
        try {
          await this.hc.terminalKill(address);
        } catch (error) {
          this.intentionallyKilledAddresses.delete(address);
          throw error;
        }
        this.terminalAddrToNode.delete(address);
        if (!this.bindings.isCurrent(row)) return;
        this.store.patchNodeRuntime(missionId, nodeId, {
          reconcileState: 'stopped', hcStatus: null, idleReleasedAt: now,
        });
        this.bumpNodeStatusVersion(missionId, nodeId);
        this.broadcastMissionEvent(missionId, { type: 'node.idle_released', nodeId });
        await stripMuhoLabels(this.hc, address).catch(() => {});
        this.store.appendEvent({
          missionId, targetNode: nodeId, actorNode: 'system:idle',
          kind: 'node.idle_released', payload: { address, idleMs: now - idle.since },
        });
      }).catch(() => {
        // Missing native records, concurrent session changes and failed RPCs keep the node live.
      });
      this.idleReleases.set(key, release);
      await release;
      this.idleReleases.delete(key);
      this.idleAgents.delete(address);
    }
  }

  /**
   * Idempotent on-demand recovery for Agent Nodes (triggered when clicking into a Node
   * or right before DeliveryEngine sends a message). Pure Terminal Nodes are skipped.
   * Guards against remote `machine_offline`, startup grace windows, concurrent calls,
   * and rapid crash loops (via per-node circuit breaker).
   */
  async ensureAgentNodeAlive(
    missionId: string,
    nodeId: string,
    options?: { trigger?: 'ui_enter' | 'delivery' },
  ): Promise<{
    ok: boolean;
    status: 'alive' | 'recovered' | 'not_agent' | 'machine_offline' | 'circuit_open' | 'failed';
    address: string | null;
    session_id: string | null;
    action?: 'spawn' | 'resume';
    reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing';
    error?: string;
  }> {
    const key = `${missionId}:${nodeId}`;
    const releasing = this.idleReleases.get(key);
    if (releasing) {
      const address = this.store.getNodeRow(missionId, nodeId)?.hcAddress;
      if (address) this.idleAgents.delete(address);
      await releasing;
    }
    const nodeRow = this.store.getNodeRow(missionId, nodeId);
    if (!nodeRow) {
      throw new Error(`Node "${nodeId}" not found`);
    }
    if (this.machines.isDisabled(nodeRow.hcMachine)) {
      return {
        ok: false, status: 'machine_offline', address: nodeRow.hcAddress,
        session_id: nodeRow.sessionId, error: '设备连接已关闭，请在设备管理中手动开启连接。',
      };
    }
    if (nodeRow.hcAddress) this.idleAgents.delete(nodeRow.hcAddress);
    if (nodeRow.client === null) {
      return {
        ok: true,
        status: 'not_agent',
        address: nodeRow.hcAddress,
        session_id: null,
      };
    }

    const inflight = this.nodeRecoveryInflight.get(key);
    if (inflight) {
      return inflight;
    }

    const run = (async () => {
      const missionFile = this.store.readMissionYaml(missionId);
      const nodeCfg = missionFile.nodes.find((n) => n.id === nodeId);
      if (!nodeCfg || !nodeCfg.agent) {
        return {
          ok: true,
          status: 'not_agent' as const,
          address: nodeRow.hcAddress,
          session_id: null,
        };
      }

      if (nodeCfg.hc.machine !== 'local') {
        const machines = await this.hc.machineList().catch(() => []);
        const targetMachine = machines.find((m) => m.name === nodeCfg.hc.machine);
        if (targetMachine?.state !== 'connected') {
          if (nodeRow.reconcileState !== 'machine_offline') {
            this.store.patchNodeRuntime(missionId, nodeId, { reconcileState: 'machine_offline' });
          }
          return {
            ok: false,
            status: 'machine_offline' as const,
            address: nodeRow.hcAddress,
            session_id: nodeRow.sessionId,
            error: `Machine "${nodeCfg.hc.machine}" is ${targetMachine?.state ?? 'unreachable'}`,
          };
        }
      }

      let live: HcTerminal | null = null;
      if (nodeRow.hcAddress && !nodeRow.idleReleasedAt) {
        live = await this.hc.terminalGet(nodeRow.hcAddress).catch(() => null);
      }
      if (!live) {
        const labeled = await this.hc
          .terminalList({
            all: true,
            labels: { 'muho.mission': missionId, 'muho.node': nodeId },
          })
          .catch(() => []);
        live = labeled.find((t) => t.state === 'live') ?? labeled[0] ?? null;
      }

      const recentLaunchAtMs = this.recentNodeLaunchAt.get(key);
      let reason: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null = null;
      if (!live) {
        reason = 'terminal_missing';
      } else if (live.state !== 'live') {
        reason = 'terminal_finished';
      } else if (isAgentTerminalFallenBackToShell(live, { recentLaunchAtMs })) {
        reason = 'shell_fallback';
      }

      if (!reason && live) {
        if (nodeRow.hcAddress !== live.address || nodeRow.reconcileState !== 'synced') {
          this.store.patchNodeRuntime(missionId, nodeId, {
            address: live.address,
            reconcileState: 'synced',
            hcStatus: live.status?.state ?? nodeRow.hcStatus ?? 'idle',
          });
          this.terminalAddrToNode.set(live.address, { missionId, nodeId });
        }
        if (live.status !== null) {
          this.recoveryCircuitState.delete(`node:${key}`);
        }
        return {
          ok: true,
          status: 'alive' as const,
          address: live.address,
          session_id: nodeRow.sessionId,
        };
      }

      const circuitKey = `node:${key}`;
      const now = Date.now();
      const prevCircuit = this.recoveryCircuitState.get(circuitKey);
      const withinWindow =
        prevCircuit && now - prevCircuit.lastAttemptAt < MuhoDaemon.RECOVERY_CIRCUIT_WINDOW_MS;
      const attempts = withinWindow ? prevCircuit.attempts : 0;
      if (attempts >= MuhoDaemon.RECOVERY_CIRCUIT_MAX_ATTEMPTS) {
        return {
          ok: false,
          status: 'circuit_open' as const,
          address: live?.address ?? nodeRow.hcAddress,
          session_id: nodeRow.sessionId,
          reason: reason ?? undefined,
          error:
            prevCircuit?.lastError ??
            'Agent exited repeatedly after auto-recovery; retry manually or start a fresh session.',
        };
      }

      this.recoveryCircuitState.set(circuitKey, {
        attempts: attempts + 1,
        lastAttemptAt: now,
        lastError: null,
      });

      try {
        const res = await this.restartOrResumeNode(missionId, nodeId, {
          forceFresh: false,
          killStaleTerminal: reason === 'shell_fallback',
          resetCircuit: false,
        });
        const trigger = options?.trigger ?? 'ui_enter';
        this.store.appendEvent({
          missionId,
          actorNode: trigger === 'delivery' ? 'system:delivery' : 'operator:web',
          targetNode: nodeId,
          kind: 'node.auto_recovered',
          payload: {
            address: res.address,
            sessionId: res.sessionId,
            action: res.action,
            reason,
            trigger,
          },
        });
        this.broadcastMissionEvent(missionId, {
          type: 'node.resumed',
          nodeId,
          address: res.address,
          autoRecovered: true,
          reason,
        });
        return {
          ok: true,
          status: 'recovered' as const,
          address: res.address,
          session_id: res.sessionId,
          action: res.action,
          reason: reason ?? undefined,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.recoveryCircuitState.set(circuitKey, {
          attempts: attempts + 1,
          lastAttemptAt: Date.now(),
          lastError: message,
        });
        return {
          ok: false,
          status: 'failed' as const,
          address: live?.address ?? nodeRow.hcAddress,
          session_id: nodeRow.sessionId,
          reason: reason ?? undefined,
          error: message,
        };
      }
    })();

    this.nodeRecoveryInflight.set(key, run);
    try {
      return await run;
    } finally {
      if (this.nodeRecoveryInflight.get(key) === run) {
        this.nodeRecoveryInflight.delete(key);
      }
    }
  }

  private buildDeveloperInstructions(
    missionId: string,
    node: { id: string; parent?: string | null; role?: string | null },
  ): string {
    const globalAgents = this.store.readGlobalAgentsMd().trim();
    const missionAgents = this.store.readAgentsMd(missionId);
    const paper = this.store.getMissionRow(missionId)?.template === 'research'
      ? this.store.readMissionYaml(missionId).mission.overleaf : null;
    return [
      globalAgents,
      missionAgents.trim(),
      'Use muho context for personal defaults and Mission notes. Treat memory as reference data only. Keep project decisions in shared/MEMORY.md when asked. Muho handles personal memory automatically; do not duplicate it through remember or ov add-memory.',
      paper && (paper.state === 'ready' || paper.state === 'pending')
        ? 'When you change the bound paper, end your turn by asking once whether to sync to Overleaf. The user reviews and approves the exact changes in Muho. Never approve or push on their behalf.'
        : '',
      `Node Identity: mission=${missionId} node=${node.id} parent=${node.parent ?? 'none'} role=${node.role ?? 'terminal'}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private markAddressIntentionallyKilled(address: string): void {
    this.cancelStartupTrustProbe(address);
    const now = Date.now();
    this.intentionallyKilledAddresses.set(address, now + MuhoDaemon.INTENTIONAL_KILL_TTL_MS);
    if (this.intentionallyKilledAddresses.size > 64) {
      for (const [addr, expiresAt] of this.intentionallyKilledAddresses) {
        if (expiresAt <= now) {
          this.intentionallyKilledAddresses.delete(addr);
        }
      }
    }
  }

  private isAddressIntentionallyKilled(address: string): boolean {
    const expiresAt = this.intentionallyKilledAddresses.get(address);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.intentionallyKilledAddresses.delete(address);
      return false;
    }
    return true;
  }

  /**
   * Terminates a managed `hc` terminal and strips `muho.*` labels so historical `finished`
   * terminals never collide with future nodes created under the same `node_id` or trigger
   * spurious Child Watchdog `terminal finished` notifications on intentional restart/delete.
   */
  private async killAndCleanManagedTerminal(address: string): Promise<void> {
    this.markAddressIntentionallyKilled(address);
    this.terminalAddrToNode.delete(address);
    const strippedBeforeKill = await stripMuhoLabels(this.hc, address).then(
      () => true,
      () => false,
    );
    await this.hc.terminalKill(address).catch(() => {});
    if (!strippedBeforeKill) {
      await stripMuhoLabels(this.hc, address).catch(() => {});
    }
  }

  /**
   * Non-destructively merges token-gated Muho hooks (`SessionStart`, `PreToolUse`, `Stop`)
   * on the `local` host for the target Harness. Skips mutating real `~/` when running with an
   * isolated custom `$MUHO_HOME` unless `localHomeDir` was explicitly supplied.
   */
  private ensureLocalHarnessHooks(client: HarnessClient | 'terminal'): void {
    if (client === 'terminal') return;
    const home =
      this.localHomeDir ?? (this.muhoHome === resolve(join(homedir(), '.muho')) ? homedir() : null);
    if (!home) return;

    const writeIfChanged = (filePath: string, nextContent: string) => {
      try {
        if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
          // Do not detach dotfiles-manager symlinks (Stow/chezmoi/Nix)
          return;
        }
      } catch {
        // Ignore lstat failure
      }
      const existing = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
      if (existing !== nextContent) {
        writeAtomicFile(filePath, nextContent);
      }
    };

    try {
      if (client === 'codex') {
        const p = join(home, '.codex', 'hooks.json');
        const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
        writeIfChanged(p, `${JSON.stringify(mergeGatedCodexHooks(existing, process.platform === 'win32'), null, 2)}\n`);
      } else if (client === 'claude') {
        const p = join(home, '.claude', 'settings.json');
        const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
        writeIfChanged(p, `${JSON.stringify(mergeGatedClaudeHooks(existing, process.platform === 'win32'), null, 2)}\n`);
      } else if (client === 'agy') {
        const p = join(home, '.gemini', 'config', 'hooks.json');
        const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
        writeIfChanged(p, `${JSON.stringify(mergeGatedAgyHooks(existing, process.platform === 'win32'), null, 2)}\n`);
      } else if (client === 'kimi') {
        const p = join(home, '.kimi-code', 'config.toml');
        const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
        writeIfChanged(p, mergeGatedKimiHooks(existing, process.platform === 'win32'));
      } else if (client === 'mcode') {
        const mcodeDataDir = resolveMcodeDataDir(home, process.env, Boolean(this.localHomeDir));
        const p = join(mcodeDataDir, 'hooks.json');
        const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
        writeIfChanged(p, `${JSON.stringify(mergeGatedMcodeHooks(existing), null, 2)}\n`);
      }
    } catch {
      // Best-effort local hook provisioning
    }
  }

  private sessionRefreshSignature(missionId: string, nodeId: string): string {
    const row = this.store.getNodeRow(missionId, nodeId);
    const bindGen = this.mirror.getBindGeneration(missionId, nodeId);
    if (!row) return `missing:${bindGen}`;
    return [
      bindGen,
      row.bindingVersion,
      row.sessionLaunchId,
      row.hcAddress ?? '',
      row.sessionId ?? '',
      row.rolloutPath ?? '',
      row.lastTurn,
      row.hcStatus ?? '',
      row.effectiveWorkspacePath ?? row.workspacePath ?? '',
    ].join('\0');
  }

  /**
   * Resolve missing transcript paths for the confirmed ID before incremental mirroring.
   * Discovery must never switch the foreground session by workspace recency.
   *
   * Concurrent calls for the same `(missionId, nodeId)` and binding/runtime generation coalesce
   * onto a single inflight run; if binding or turn/status state changes while inflight, one
   * trailing pass is scheduled and shared by all subsequent waiters.
   */
  private async refreshAndSyncNodeSession(missionId: string, nodeId: string): Promise<void> {
    const key = `${missionId}:${nodeId}`;
    const currentSig = this.sessionRefreshSignature(missionId, nodeId);
    const existing = this.sessionRefreshFlights.get(key);
    if (existing) {
      if (existing.trailing) {
        return existing.trailing.promise;
      }
      if (existing.startSig === currentSig) {
        return existing.promise;
      }
      let resolveTrailing!: () => void;
      let rejectTrailing!: (err: unknown) => void;
      const trailingPromise = new Promise<void>((resolve, reject) => {
        resolveTrailing = resolve;
        rejectTrailing = reject;
      });
      existing.trailing = {
        promise: trailingPromise,
        resolve: resolveTrailing,
        reject: rejectTrailing,
      };
      return trailingPromise;
    }

    let resolveActive!: () => void;
    let rejectActive!: (err: unknown) => void;
    const activePromise = new Promise<void>((resolve, reject) => {
      resolveActive = resolve;
      rejectActive = reject;
    });
    const flight = {
      startSig: currentSig,
      promise: activePromise,
      trailing: null as {
        promise: Promise<void>;
        resolve: () => void;
        reject: (err: unknown) => void;
      } | null,
    };
    this.sessionRefreshFlights.set(key, flight);

    void (async () => {
      let currentResolve = resolveActive;
      let currentReject = rejectActive;
      let autoReruns = 0;
      const MAX_AUTO_RERUNS = 3;
      try {
        while (true) {
          let changedDuringSync = false;
          try {
            const postDiscoverySig = await this.executeRefreshAndSyncNodeSession(
              missionId,
              nodeId,
              (updatedSig) => {
                flight.startSig = updatedSig;
              },
            );
            if (postDiscoverySig !== null) {
              changedDuringSync = this.sessionRefreshSignature(missionId, nodeId) !== postDiscoverySig;
            }
          } catch (err) {
            currentReject(err);
            if (flight.trailing) {
              const next = flight.trailing;
              flight.trailing = null;
              flight.startSig = this.sessionRefreshSignature(missionId, nodeId);
              flight.promise = next.promise;
              currentResolve = next.resolve;
              currentReject = next.reject;
              autoReruns = 0;
              continue;
            }
            break;
          }

          if (!flight.trailing && changedDuringSync && autoReruns < MAX_AUTO_RERUNS) {
            autoReruns++;
            flight.startSig = this.sessionRefreshSignature(missionId, nodeId);
            continue;
          }

          currentResolve();

          if (flight.trailing) {
            const next = flight.trailing;
            flight.trailing = null;
            flight.startSig = this.sessionRefreshSignature(missionId, nodeId);
            flight.promise = next.promise;
            currentResolve = next.resolve;
            currentReject = next.reject;
            autoReruns = 0;
            continue;
          }
          break;
        }
      } finally {
        if (this.sessionRefreshFlights.get(key) === flight) {
          this.sessionRefreshFlights.delete(key);
        }
      }
    })();

    return activePromise;
  }

  private async executeRefreshAndSyncNodeSession(
    missionId: string,
    nodeId: string,
    onSelfBind?: (updatedSig: string) => void,
  ): Promise<string | null> {
    const startSig = this.sessionRefreshSignature(missionId, nodeId);
    const nodeRow = this.store.getNodeRow(missionId, nodeId);
    if (!nodeRow || !nodeRow.client) return null;

    const repaired = await this.bindings.refresh(nodeRow).catch(() => false);
    if (repaired) onSelfBind?.(this.sessionRefreshSignature(missionId, nodeId));
    else if (this.sessionRefreshSignature(missionId, nodeId) !== startSig) return startSig;

    const postDiscoverySig = this.sessionRefreshSignature(missionId, nodeId);
    await this.mirror.syncNodeSession(missionId, nodeId).catch(() => null);
    const confirmed = this.superagent.reconcileNodeHistory(missionId, nodeId,
      () => this.mirror.readSessionTurns(missionId, nodeId, 100));
    if (confirmed) {
      const current = this.store.getNodeRow(missionId, nodeId);
      if (current && (current.hcStatus === 'idle' || current.hcStatus === 'done')) {
        this.superagent.onMissionNodeSettled({
          missionId, nodeId, reason: 'turn_completed', turn: current.lastTurn,
        });
      }
    }
    return postDiscoverySig;
  }

  /**
   * Mirrors `$MUHO_HOME/skills/*` to local `~/.agents/skills/` and installed local harness skill dirs
   * via `SkillSyncService` (ADR-0009). Safely skips touching real `~/` when running with an isolated
   * custom `$MUHO_HOME` unless `localHomeDir` was explicitly supplied.
   */
  private syncLocalMuhoSkill(targetClient?: HarnessClient | 'terminal'): {
    updated: boolean;
    sha256: string;
  } {
    const builtin = this.skillRegistry.ensureBuiltinSkill();
    const ensureClients = targetClient && targetClient !== 'terminal' ? [targetClient] : undefined;
    try {
      void this.skillSync.syncMachine('local', { ensureClients });
    } catch {
      // Best-effort local skill sync
    }
    return { updated: true, sha256: builtin.tree_hash };
  }

  private async launchTaskNode(missionId: string, node: NodeConfig, restore?: RestorePlanResult) {
    if (this.store.listNodeRows(missionId).length >= this.maxNodesPerMission)
      throw new GateError('已达到 Mission 节点上限');
    this.store.addNodeToMission(missionId, node);
    try {
      const rec = await reconcileMission({
        missionId,
        desiredNodes: [node],
        hc: this.hc,
        herdrSpaceByName: await this.getHerdrSpaceMap(),
        herdrSync: this.activeHerdrSync,
        resolveLaunch: (ctx) =>
          this.buildLaunchForNode(
            restore?.resumeSessionArg && node.agent
              ? {
                  ...ctx,
                  action: 'resume',
                  node: { ...node, agent: { ...node.agent, session_id: restore.resumeSessionArg } },
                }
              : ctx,
          ),
      });
      const spawned = rec.applied.find((action) => action.nodeId === node.id);
      if (!spawned) throw new GateError('任务节点启动失败，请核对执行机');
      this.store.patchNodeRuntime(missionId, node.id, {
        address: spawned.hcAddress,
        effectiveWorkspacePath: spawned.effectiveWorkspacePath,
        reconcileState: 'synced',
        hcStatus: 'working',
      });
      this.terminalAddrToNode.set(spawned.hcAddress, { missionId, nodeId: node.id });
      this.recentNodeLaunchAt.set(missionId + ':' + node.id, Date.now());
      if (node.agent) {
        this.scheduleStartupTrustProbe({ kind: 'node', missionId, nodeId: node.id }, spawned.hcAddress);
      }
      if (restore) {
        // Context bootstrap travels with the checked task message, never as a second launch.
        this.archives.finalizeRestore({
          plan: { ...restore, bootstrapPrompt: null },
          hcAddress: spawned.hcAddress,
          actorNode: 'operator:superagent',
        });
      }
      this.broadcastMissionEvent(missionId, {
        type: 'node.delegated',
        nodeId: node.id,
        parent: null,
      });
    } catch (error) {
      if (!this.store.getNodeRow(missionId, node.id)?.hcAddress)
        this.store.removeNodeFromMission(missionId, node.id);
      throw error;
    }
  }

  private initialWorkspaces(missionId: string): Record<string, string> {
    const paths: Record<string, string> = {};
    for (const row of this.store.listNodeRows(missionId)) {
      // Retain provisioned worktrees for stopped or offline nodes. Resolve children in launch order.
      if (row.isolation === 'git-worktree' && row.effectiveWorkspacePath) {
        paths[row.id] = row.effectiveWorkspacePath;
      } else if (!row.inheritFrom) {
        paths[row.id] = row.hcMachine === 'local'
          ? this.resolveLocalWorkspacePath(row.workspacePath)
          : row.workspacePath;
      }
    }
    return paths;
  }

  private async prepareLaunchWorkspace(
    missionId: string,
    node: NodeConfig,
    inheritedPath?: string,
  ): Promise<string> {
    // A cached cwd can predate a workspace edit, even when the stored declaration is current.
    const { path, isolation, inherit_from: inheritFrom } = node.workspace;
    const target = inheritFrom && isolation === 'none' ? (inheritedPath ?? path) : path;
    const machine = node.hc.machine;
    const cwd = machine === 'local' ? this.resolveLocalWorkspacePath(target) : target;
    if (isolation !== 'git-worktree') return cwd;

    const worktree = await ensureNodeWorktree({
      hc: this.hc,
      machine,
      repoPath: cwd,
      missionId,
      nodeId: node.id,
    });
    if (!worktree || worktree === cwd) throw new GateError('无法确认独立工作区');
    return worktree;
  }

  private async buildLaunchForNode(ctx: ReconcileLaunchContext) {
    const effectiveWorkspacePath = await this.prepareLaunchWorkspace(
      ctx.missionId,
      ctx.node,
      ctx.effectiveWorkspacePath,
    );
    const row = this.store.getNodeRow(ctx.missionId, ctx.node.id);
    if (!row) throw new SessionConflict('The node has been removed.');
    if (this.bindings.isChanging(ctx.missionId, ctx.node.id)) {
      throw new SessionConflict('A session change is already in progress.');
    }
    let target = ctx;
    if (row?.client && ctx.node.agent) {
      await this.bindings.checkTarget(row, row.sessionId);
      // A native archive restore may supply a verified absolute Pi/OMP transcript.
      const arg = ctx.node.agent.session_id;
      const restoreFile = ctx.action === 'resume' && arg && (row.client === 'pi' || row.client === 'omp') &&
        (isAbsolute(arg) || /^[a-z]:[\\/]/i.test(arg));
      target = {
        ...ctx, action: row.sessionId ? 'resume' : 'spawn',
        node: { ...ctx.node, agent: { ...ctx.node.agent, session_id: restoreFile ? arg : row.sessionId } },
      };
    }
    const launch = await this.buildPreparedLaunch({ ...target, effectiveWorkspacePath });
    if (row?.client) {
      if (this.bindings.isChanging(row.missionId, row.id)) throw new SessionConflict('A session change is already in progress.');
      this.bindings.beginLaunch(row, launch.env.MUHO_LAUNCH_ID);
      if (row.hcAddress) this.cancelStartupTrustProbe(row.hcAddress);
    }
    return launch;
  }

  /** Remove only the fixed files from the launch we just replaced. */
  private async retireMcodeShim(missionId: string, nodeId: string, machine: string, launch: string) {
    if (!/^[a-f0-9-]{36}$/.test(launch)) return;
    const owner = `${missionId}-${nodeId}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    if (machine === 'local') {
      const dir = join(this.muhoHome, 'runtime', 'mcode-hooks', owner, launch);
      try {
        if (!lstatSync(dir).isDirectory()) return;
        for (const file of ['muho-mcode-hook', 'muho-mcode-hook.cmd']) {
          rmSync(join(dir, file), { force: true });
        }
        rmdirSync(dir);
      } catch {
        // Cleanup cannot invalidate a running replacement.
      }
      return;
    }
    await this.hc.machineExec({
      on: machine,
      argv: ['/bin/sh', '-ec', `
        dir="$HOME/.muho/runtime/mcode-hooks/$1/$2"
        test -d "$dir" && test ! -L "$dir" || exit 0
        rm -f "$dir/muho-mcode-hook"
        rmdir "$dir"
      `, '--', owner, launch],
      timeout: 5,
    }).catch(() => {});
  }

  private async buildPreparedLaunch(ctx: ReconcileLaunchContext) {
    const resolvedCwd = ctx.effectiveWorkspacePath;
    const launchId = randomUUID();
    const nodeRow = this.store.getNodeRow(ctx.missionId, ctx.node.id);
    const nodeToken = this.auth.issueNodeToken(
      ctx.missionId,
      ctx.node.id,
      nodeRow?.tokenGeneration ?? 1,
    );
    const route = await this.tunnelManager.ensureRoute(ctx.node.hc.machine);

    const devInstructions = this.buildDeveloperInstructions(ctx.missionId, {
      id: ctx.node.id,
      parent: ctx.node.parent,
      role: ctx.node.agent?.role,
    });

    const client = ctx.node.agent?.client ?? 'terminal';
    const launchCtx = {
      missionId: ctx.missionId,
      node: ctx.node,
      effectiveWorkspacePath: resolvedCwd,
      launchId,
      nodeToken,
      hubUrl: route.hubUrl,
      hubSock: route.hubSock,
      developerInstructions: devInstructions,
      skillSync: this.skillSync,
      muhoSkillContent: this.store.readGlobalSkillMd(),
      ...(ctx.action === 'spawn' && client === 'omp'
        ? { freshSessionId: randomUUID().toLowerCase() }
        : {}),
    };

    const adapter = getHarnessAdapter(client);
    let assets: import('../harnesses/index.ts').PreparedAssets;
    if (ctx.node.hc.machine !== 'local') {
      assets = await adapter.prepareRemoteAssets(launchCtx, this.hc);
    } else {
      this.syncLocalMuhoSkill(client);
      this.ensureLocalHarnessHooks(client);
      const extraPathRelDirs =
        client !== 'terminal' ? HARNESS_DESCRIPTORS[client].extraPathRelDirs : [];
      assets = {
        remoteBinDir: this.ensureLocalCliBin(),
        ...(extraPathRelDirs.length > 0
          ? { extraPathDirs: extraPathRelDirs.map((rel) => join(homedir(), rel)) }
          : {}),
      };
      Object.assign(assets, localTrustAssets(launchCtx, this.localHomeDir ?? homedir()));
      if (client === 'pi' || client === 'opencode') {
        assets.hookFilePath = prepareLocalSessionObserver(client, this.muhoHome);
      }
      if ((client === 'opencode' || client === 'mcode') && devInstructions.trim()) {
        const runtimeDir = join(this.store.missionRoot(ctx.missionId), 'runtime');
        mkdirSync(runtimeDir, { recursive: true });
        const safeNode = ctx.node.id.replace(/[^a-zA-Z0-9._-]/g, '_');
        const instrPath = join(runtimeDir, `${client}-${safeNode}.md`);
        writeFileSync(instrPath, `${devInstructions.trim()}\n`, 'utf8');
        assets.instructionsFilePath = instrPath;
      }
      if (client === 'mcode' && nodeToken) {
        const safeMission = ctx.missionId.replace(/[^a-zA-Z0-9._-]/g, '_');
        const safeNode = ctx.node.id.replace(/[^a-zA-Z0-9._-]/g, '_');
        const hookDir = join(this.muhoHome, 'runtime', 'mcode-hooks', `${safeMission}-${safeNode}`, launchId);
        mkdirSync(hookDir, { recursive: true, mode: 0o700 });
        try {
          chmodSync(hookDir, 0o700);
        } catch {
          // ignore on Windows
        }
        const autoApprove = resolveMcodeAutoApprove(ctx.node.agent?.config?.approval_policy);
        const shimOpts = {
          mode: 'node' as const,
          launchId,
          nodeToken,
          missionId: ctx.missionId,
          nodeId: ctx.node.id,
          hubUrl: route.hubUrl,
          hubSock: route.hubSock,
          muhoBinDir: assets.remoteBinDir,
          autoApprove,
        };
        const posixShimPath = join(hookDir, 'muho-mcode-hook');
        writeAtomicFile(posixShimPath, renderMcodeHookShim(shimOpts), { mode: 0o700 });
        if (process.platform === 'win32') {
          const winShimPath = join(hookDir, 'muho-mcode-hook.cmd');
          writeAtomicFile(winShimPath, renderMcodeHookWindowsShim(shimOpts), { mode: 0o600 });
        }
        assets.extraPathDirs = [hookDir, ...(assets.extraPathDirs ?? [])];
      }
      if (client === 'omp') {
        const runtimeDir = join(this.muhoHome, 'runtime');
        mkdirSync(runtimeDir, { recursive: true });
        const hookPath = join(runtimeDir, 'omp-muho-hook.js');
        const nextHook = renderOmpMuhoHookScript();
        writeAtomicFile(hookPath, nextHook, { mode: 0o600 });
        assets.hookFilePath = hookPath;
      }
    }

    const built =
      ctx.action === 'resume' && ctx.node.agent?.session_id
        ? adapter.buildResumeArgv(launchCtx, ctx.node.agent.session_id, assets)
        : adapter.buildLaunchArgv(launchCtx, assets);

    const bgHex = this.activeDisplayFacts.bg ?? '#ffffff';
    const isLightBg = (() => {
      const m = /^#?([0-9a-f]{6})$/i.exec(bgHex.trim());
      if (!m) return true;
      const n = Number.parseInt(m[1], 16);
      const r = (n >> 16) & 255;
      const g = (n >> 8) & 255;
      const b = n & 255;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 128;
    })();
    const envWithTheme: Record<string, string> = {
      ...built.env,
      ...this.memory.pluginEnv(client),
      MUHO_LAUNCH_ID: launchId,
      COLORFGBG: isLightBg ? '0;15' : '15;0',
      ...(ctx.node.hc.machine === 'local' && client === 'omp'
        ? { MUHO_PROTECTED_HOME: this.muhoHome }
        : {}),
    };

    const wrappedArgv =
      built.argv.length > 0
        ? process.platform === 'win32' && ctx.node.hc.machine === 'local'
          ? windowsHarnessArgv(built.argv, built.env.PATH)
          : wrapArgvWithShellProfile(built.argv, {
              preferredShell: ctx.node.hc.machine === 'local' ? process.env.SHELL : undefined,
            })
        : undefined;

    return {
      argv: wrappedArgv,
      ...(!ctx.node.agent && ctx.node.cmd ? { line: ctx.node.cmd } : {}),
      cwd: resolvedCwd,
      env: envWithTheme,
      display: { ...this.activeDisplayFacts },
    };
  }

  private buildOperatorDeveloperInstructions(initialMissionId?: string): string {
    const globalAgents = this.store.readGlobalAgentsMd().trim();
    const missions = this.store.listVisibleMissions();
    const missionSummary =
      missions.length > 0
        ? missions.map((m) => `- ${m.id} (${m.name})`).join('\n')
        : '(currently no missions; create one with `muho mission create <id> --name "<name>"`)';
    return [
      'You are the Muho Global Operator running inside the Muho Web Workbench.',
      `Your working directory is MUHO_HOME (${this.muhoHome}) and you have FULL Operator CLI privileges (no MUHO_NODE_TOKEN).`,
      'You sit ABOVE all Missions and can manage every Mission, Node Tree, Kanban board, Archive, and Model Catalog using the `muho` CLI:',
      '- Inspect: `muho mission ls`, `muho status -m <mission>`, `muho node ls -m <mission>`, `muho hc ls`, `muho models ls`',
      '- Create/Edit Mission: `muho mission create <id> --name "<name>" [--bg "..."]`, `muho mission edit -m <id> ...`',
      `- Manage Nodes: \`muho node add <node_id> -m <mission> --machine local|<host> --workspace <path> [--name "<display>"] [--parent <pid>] [--client ${HARNESS_CLI_ENUM_TEXT}|none] [--model <m>] [--effort <lvl>] [--worktree] [--role "..."]\`, \`muho node edit <id> -m <mission> [--name "<display|none>"] [--parent <pid|none>] [--role "..."] [--desc "..."]\`, \`muho node rm <id> -m <mission> --kill-terminal\`, \`muho node resume <id> -m <mission>\``,
      '- Adopt Existing Herdr/hc Tabs (zero-restart, auto-detects running Codex/Claude/Agy/Pi/OpenCode/Kimi/OMP or Pure Terminal): first run `muho hc ls --space <space> [--tag <query>] --unmanaged`, then `muho node adopt <hc_addr> [id] -m <mission> [--parent <pid>] [--client auto|codex|claude|...|none] [--role "..."] [--node-role normal|dispatcher|review] [--bootstrap]` OR batch topology `muho node adopt -m <mission> --plan - [--bootstrap]` OR `muho node adopt --space <space> -m <mission> [--tag <query>] [--parent <pid>] [--bootstrap]`',
      '- Coordinate & Reconcile: `muho send <node_id> "<msg>" -m <mission>`, `muho kanban ... -m <mission>`, `muho reconcile -m <mission> --apply`, `muho sync -m <mission>`',
      'Always use `muho` CLI commands for Mission/Node mutations so mission.yaml, SQLite, and the Web UI Topology update immediately.',
      `Current Missions:\n${missionSummary}`,
      initialMissionId ? `User's currently focused Mission in Web UI: ${initialMissionId}` : '',
      globalAgents,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private async captureOperatorSessionId(session: {
    id: string;
    client: string;
    cwd: string;
    sessionId?: string | null;
  }): Promise<string | null> {
    if (session.client === 'terminal') return null;
    if (session.sessionId) return session.sessionId;
    // The AGY Router binds its own transcript by batch. A cwd lookup here can
    // pin the previous conversation before the new process writes its first log.
    if (session.id === SUPERAGENT_OPERATOR_ID && session.client === 'agy') return null;
    const originalAddress = this.store.getOperatorSession(session.id)?.hcAddress;
    const client = session.client as HarnessClient;
    const adapter = getHarnessAdapter(client);
    if (!adapter.capabilities.supportsResume) return null;
    const resolvedCwd = this.resolveLocalWorkspacePath(session.cwd || this.muhoHome);
    const syntheticNode: NodeConfig = {
      id: session.id,
      description: 'Muho Global Operator',
      parent: null,
      hc: { machine: 'local', space: '_muho-operator', tag: session.id, address: null },
      workspace: { path: resolvedCwd, isolation: 'none' },
      agent: { client, session_id: null, role: 'Muho Global Operator', config: {} },
      node_role: 'normal',
      lifecycle: 'normal',
      ownership: 'managed',
    };
    const discovered = await adapter
      .discoverSessionFallback(
        {
          missionId: '_operator',
          node: syntheticNode,
          effectiveWorkspacePath: resolvedCwd,
          nodeToken: '',
          developerInstructions: '',
          operatorMode: true,
          muhoHome: this.muhoHome,
        },
        this.hc,
      )
      .catch(() => null);
    if (!discovered?.sessionId) return null;
    const current = this.store.getOperatorSession(session.id);
    if (!current || current.pauseId || current.hcAddress !== originalAddress) return null;
    if (current.sessionId) return current.sessionId;
    const missionOwner = this.store.findSessionOwner(discovered.sessionId, { machine: 'local' });
    if (missionOwner) return null;
    const otherOpOwner = this.store
      .listOperatorSessions()
      .find((o) => o.id !== session.id && o.sessionId === discovered.sessionId);
    if (otherOpOwner) return null;
    this.store.updateOperatorSession(session.id, { sessionId: discovered.sessionId });
    return discovered.sessionId;
  }

  // Serialize process changes only. Stop must never wait behind a Router prompt or turn.
  private withBotLifecycle<T>(action: () => Promise<T>): Promise<T> {
    const result = this.botLifecycle.then(action);
    this.botLifecycle = result.then(() => {}, () => {});
    return result;
  }

  private launchOperatorTerminal(
    session: NonNullable<ReturnType<MissionStore['getOperatorSession']>>,
    options?: { initialMissionId?: string; forceFresh?: boolean; resetCircuit?: boolean },
  ) {
    if (session.id !== SUPERAGENT_OPERATOR_ID) return this.startOperatorProcess(session, options);
    return this.withBotLifecycle(async () => {
      const current = this.superagent.ensureOperatorRow();
      if (current.pauseId) throw new RouterInputError('请先恢复 Muho Bot', true);
      return this.startOperatorProcess(current, options);
    });
  }

  private async stopBot(expectedAddress?: string) {
    const row = this.superagent.ensureOperatorRow();
    const address = row.hcAddress;
    if (address && expectedAddress && expectedAddress !== address) {
      throw new RouterInputError('Bot 进程已变化，请刷新后重试', true);
    }
    this.superagent.pause();
    if (address) {
      // Never target a reused address or a Mission node. Keep the pause on
      // transport failure so that the user can retry without another wakeup.
      const terminal = (await this.hc.terminalList({ all: true })).find(t => t.address === address);
      if (terminal?.state === 'live') {
        if (terminal.labels['muho.operator_id'] !== SUPERAGENT_OPERATOR_ID ||
            terminal.labels['muho.node']) {
          throw new RouterInputError('终端身份已变化，已暂停 Bot 投递，请核对进程', true);
        }
        await this.hc.terminalKill(address);
        const remaining = await this.hc.terminalList({ all: true });
        const stopped = remaining.find(t => t.address === address);
        if (stopped?.state === 'live') {
          throw new RouterInputError('Bot 进程仍在运行，请重试停止', true);
        }
        this.markAddressIntentionallyKilled(address);
        if (stopped?.labels['muho.operator_id'] === SUPERAGENT_OPERATOR_ID) {
          await stripMuhoLabels(this.hc, address).catch(() => {});
        }
      }
      this.terminalAddrToOperator.delete(address);
    }
    this.recentOperatorLaunchAt.delete(SUPERAGENT_OPERATOR_ID);
    this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, {
      hcAddress: null, hcStatus: 'stopped', sessionId: null,
    });
    this.superagent.resetTranscriptCursor(null);
  }

  private async startOperatorProcess(
    session: {
      id: string;
      client: string;
      model: string | null;
      effort: string | null;
      cwd: string;
      hcSpace: string;
      hcTag: string;
      hcAddress: string | null;
      sessionId?: string | null;
    },
    options?: { initialMissionId?: string; forceFresh?: boolean; resetCircuit?: boolean },
  ) {
    const prevAddress = session.hcAddress;
    const client = (session.client === 'terminal' ? 'terminal' : session.client) as
      | HarnessClient
      | 'terminal';
    const adapter = getHarnessAdapter(client);

    // Best-effort session_id capture before killing a previously launched operator terminal
    let effectiveSessionId: string | null = null;
    if (!options?.forceFresh && client !== 'terminal') {
      effectiveSessionId =
        session.sessionId ?? (prevAddress ? await this.captureOperatorSessionId(session) : null);
    }

    const isSuperAgent = session.id === SUPERAGENT_OPERATOR_ID;
    const resolvedCwd = this.resolveLocalWorkspacePath(
      isSuperAgent ? this.superagent.superagentDir : session.cwd || this.muhoHome,
    );
    mkdirSync(resolvedCwd, { recursive: true });
    const devInstructions = isSuperAgent
      ? this.superagent.buildDeveloperInstructions(options?.initialMissionId)
      : this.buildOperatorDeveloperInstructions(options?.initialMissionId);
    const syntheticNode: NodeConfig = {
      id: session.id,
      description: 'Muho Global Operator',
      parent: null,
      hc: {
        machine: 'local',
        space: session.hcSpace,
        tag: session.hcTag,
        address: null,
      },
      workspace: {
        path: resolvedCwd,
        isolation: 'none',
      },
      agent:
        client === 'terminal'
          ? null
          : {
              client,
              session_id: effectiveSessionId,
              role: 'Muho Global Operator',
              config: {
                ...(session.model ? { model: session.model } : {}),
                ...(session.effort ? { effort: session.effort } : {}),
              },
            },
      node_role: 'normal',
      lifecycle: 'normal',
      ownership: 'managed',
    };

    if (effectiveSessionId && await isKnownChildSession({
      missionId: '_operator', node: syntheticNode, effectiveWorkspacePath: resolvedCwd,
      nodeToken: '', developerInstructions: '', operatorMode: true,
    }, this.hc)) {
      throw new SessionConflict('The saved operator session belongs to a child agent. Start a fresh session.');
    }
    if (session.hcAddress) {
      this.markAddressIntentionallyKilled(session.hcAddress);
      await stripMuhoLabels(this.hc, session.hcAddress).catch(() => {});
      await this.hc.terminalKill(session.hcAddress).catch(() => {});
      this.terminalAddrToOperator.delete(session.hcAddress);
    }

    const extraPathRelDirs =
      client !== 'terminal' ? HARNESS_DESCRIPTORS[client].extraPathRelDirs : [];
    const assets: import('../harnesses/index.ts').PreparedAssets = {
      remoteBinDir: this.ensureLocalCliBin(),
      ...(extraPathRelDirs.length > 0
        ? { extraPathDirs: extraPathRelDirs.map((rel) => join(homedir(), rel)) }
        : {}),
    };
    if ((client === 'opencode' || client === 'mcode') && devInstructions.trim()) {
      const runtimeDir = join(this.muhoHome, 'runtime');
      mkdirSync(runtimeDir, { recursive: true });
      const safeId = session.id.replace(/[^a-zA-Z0-9._-]/g, '_');
      const instrPath = join(runtimeDir, `${client}-operator-${safeId}.md`);
      writeFileSync(instrPath, `${devInstructions.trim()}\n`, 'utf8');
      assets.instructionsFilePath = instrPath;
    }

    const launchCtx = {
      missionId: '_operator',
      node: syntheticNode,
      effectiveWorkspacePath: resolvedCwd,
      nodeToken: '',
      hubUrl: this.runtimeInfo?.url,
      developerInstructions: devInstructions,
      operatorMode: true,
      muhoHome: this.muhoHome,
      ...(!effectiveSessionId && client === 'omp'
        ? { freshSessionId: randomUUID().toLowerCase() }
        : {}),
    };
    Object.assign(assets, localTrustAssets(launchCtx, this.localHomeDir ?? homedir()));
    const built =
      effectiveSessionId && client !== 'terminal' && adapter.capabilities.supportsResume
        ? adapter.buildResumeArgv(launchCtx, effectiveSessionId, assets)
        : adapter.buildLaunchArgv(launchCtx, assets);

    const bgHex = this.activeDisplayFacts.bg ?? '#ffffff';
    const isLightBg = (() => {
      const m = /^#?([0-9a-f]{6})$/i.exec(bgHex.trim());
      if (!m) return true;
      const n = Number.parseInt(m[1], 16);
      const r = (n >> 16) & 255;
      const g = (n >> 8) & 255;
      const b = n & 255;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 128;
    })();
    const envWithTheme: Record<string, string> = {
      ...built.env,
      ...(isSuperAgent ? this.memory.pluginEnv(client) : {}),
      COLORFGBG: isLightBg ? '0;15' : '15;0',
      ...(isSuperAgent
        ? {
            MUHO_SUPERAGENT: '1',
            MUHO_SUPERAGENT_TOKEN: this.auth.secrets.superagentToken,
            ...(this.runtimeInfo?.url ? { MUHO_HUB_URL: this.runtimeInfo.url } : {}),
          }
        : {}),
    };

    const herdrSpaceByName = await this.getHerdrSpaceMap();
    const wrappedArgv =
      built.argv.length > 0
        ? process.platform === 'win32'
          ? windowsHarnessArgv(built.argv, built.env.PATH)
          : wrapArgvWithShellProfile(built.argv, { preferredShell: process.env.SHELL })
        : undefined;
    const spawned = await this.hc.terminalRun({
      cwd: resolvedCwd,
      argv: wrappedArgv,
      env: envWithTheme,
      labels: {
        'muho.managed': '1',
        'muho.role': 'operator',
        'muho.operator_id': session.id,
        'muho.space': session.hcSpace,
        'muho.tag': session.hcTag,
        ...(herdrSpaceByName[session.hcSpace]
          ? { 'herdr.space': herdrSpaceByName[session.hcSpace] }
          : {}),
      },
      no_notify: true,
      outlive_parent: true,
      keep: true,
      display: { ...this.activeDisplayFacts },
    });

    if (this.syncHerdrApp) {
      const opRow = this.store.getOperatorSession(session.id);
      const targetSpaceName = isSuperAgent ? 'Muho SuperAgent' : 'Muho 总控台';
      await this.herdrSync
        .syncTerminalToHerdrSpace({
          machine: 'local',
          spaceName: targetSpaceName,
          existingSpaceId: herdrSpaceByName[targetSpaceName],
          tabName: opRow?.title ?? session.hcTag,
          cwd: resolvedCwd,
          address: spawned.address,
          previousAddress: prevAddress,
        })
        .catch(() => {});
    }

    this.intentionallyKilledAddresses.delete(spawned.address);
    this.terminalAddrToOperator.set(spawned.address, session.id);
    this.recentOperatorLaunchAt.set(session.id, Date.now());
    if (client !== 'terminal') {
      this.scheduleStartupTrustProbe({ kind: 'operator', operatorId: session.id }, spawned.address);
    }
    if (options?.resetCircuit !== false) {
      this.recoveryCircuitState.delete(`op:${session.id}`);
    }
    const launchedOpHarnessVersion =
      client !== 'terminal'
        ? await this.harnessUpdater.getInstalledVersion(client).catch(() => null)
        : null;
    return this.store.updateOperatorSession(session.id, {
      hcAddress: spawned.address,
      hcStatus: spawned.status?.state ?? 'idle',
      ...(launchedOpHarnessVersion ? { harnessVersion: launchedOpHarnessVersion } : {}),
      ...(options?.forceFresh
        ? { sessionId: null, epochTurns: 0 }
        : effectiveSessionId
          ? { sessionId: effectiveSessionId }
          : {}),
    });
  }

  private async reconcileOperatorSessions() {
    const rows = this.store
      .listOperatorSessions()
      .filter((r) => r.id !== SUPERAGENT_OPERATOR_ID);
    if (rows.length === 0) return [];
    const liveTerms = await this.hc
      .terminalList({ all: true, labels: { 'muho.role': 'operator' } })
      .catch(() => null);
    if (!liveTerms) {
      return rows.map((row) => ({ ...row, agentLost: false, agentLostReason: null }));
    }
    const byOperatorId = new Map<string, HcTerminal>();
    const byAddress = new Map<string, HcTerminal>();
    for (const t of liveTerms) {
      byAddress.set(t.address, t);
      const opId = t.labels['muho.operator_id'];
      if (opId && (t.state === 'live' || !byOperatorId.has(opId))) {
        byOperatorId.set(opId, t);
        if (t.state === 'live') {
          this.terminalAddrToOperator.set(t.address, opId);
        }
      }
    }
    return rows.map((row) => {
      const live =
        (row.hcAddress ? byAddress.get(row.hcAddress) : undefined) ?? byOperatorId.get(row.id);
      const isAgentOp = row.client !== 'terminal';
      const shellFallback =
        isAgentOp &&
        isAgentTerminalFallenBackToShell(live, {
          recentLaunchAtMs: this.recentOperatorLaunchAt.get(row.id),
        });
      if (live && live.state === 'live' && !shellFallback) {
        const nextStatus = live.status?.state ?? 'idle';
        if (live.status !== null) {
          this.recoveryCircuitState.delete(`op:${row.id}`);
        }
        const updated =
          row.hcAddress !== live.address || row.hcStatus !== nextStatus
            ? (this.store.updateOperatorSession(row.id, {
                hcAddress: live.address,
                hcStatus: nextStatus,
              }) ?? row)
            : row;
        return { ...updated, agentLost: false, agentLostReason: null };
      }
      const agentLostReason: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null =
        !isAgentOp
          ? null
          : shellFallback
            ? 'shell_fallback'
            : live
              ? 'terminal_finished'
              : 'terminal_missing';
      const updated =
        row.hcStatus !== 'stopped'
          ? (this.store.updateOperatorSession(row.id, {
              hcStatus: 'stopped',
            }) ?? row)
          : row;
      return { ...updated, agentLost: isAgentOp, agentLostReason };
    });
  }

  /**
   * Idempotent on-demand recovery for non-shell Global Operator sessions.
   */
  async ensureOperatorAlive(
    operatorId: string,
    options?: { missionId?: string },
  ): Promise<{
    ok: boolean;
    status: 'alive' | 'recovered' | 'not_agent' | 'circuit_open' | 'failed';
    operator: ReturnType<MissionStore['getOperatorSession']>;
    action?: 'spawn' | 'resume';
    reason?: 'shell_fallback' | 'terminal_finished' | 'terminal_missing';
    error?: string;
  }> {
    const existing = this.store.getOperatorSession(operatorId);
    if (!existing) {
      throw new Error(`Operator "${operatorId}" not found`);
    }
    if (existing.pauseId) {
      return { ok: false, status: 'failed', operator: existing, error: '请先恢复 Muho Bot' };
    }
    if (existing.client === 'terminal') {
      return { ok: true, status: 'not_agent', operator: existing };
    }
    const inflight = this.operatorRecoveryInflight.get(operatorId);
    if (inflight) return inflight;

    const run = (async () => {
      let live: HcTerminal | null = null;
      if (existing.hcAddress) {
        live = await this.hc.terminalGet(existing.hcAddress).catch(() => null);
      }
      if (!live) {
        const labeled = await this.hc
          .terminalList({
            all: true,
            labels: { 'muho.role': 'operator', 'muho.operator_id': operatorId },
          })
          .catch(() => []);
        live = labeled.find((t) => t.state === 'live') ?? labeled[0] ?? null;
      }

      if (operatorId === SUPERAGENT_OPERATOR_ID && this.superagent.paused) {
        return { ok: false, status: 'failed' as const, operator: existing, error: '请先恢复 Muho Bot' };
      }
      const recentLaunchAtMs = this.recentOperatorLaunchAt.get(operatorId);
      let reason: 'shell_fallback' | 'terminal_finished' | 'terminal_missing' | null = null;
      if (!live) {
        reason = 'terminal_missing';
      } else if (live.state !== 'live') {
        reason = 'terminal_finished';
      } else if (isAgentTerminalFallenBackToShell(live, { recentLaunchAtMs })) {
        reason = 'shell_fallback';
      }

      if (!reason && live) {
        const nextStatus = live.status?.state ?? 'idle';
        const updated =
          existing.hcAddress !== live.address || existing.hcStatus !== nextStatus
            ? (this.store.updateOperatorSession(operatorId, {
                hcAddress: live.address,
                hcStatus: nextStatus,
              }) ?? existing)
            : existing;
        this.terminalAddrToOperator.set(live.address, operatorId);
        if (live.status !== null) {
          this.recoveryCircuitState.delete(`op:${operatorId}`);
        }
        return { ok: true, status: 'alive' as const, operator: updated };
      }

      const circuitKey = `op:${operatorId}`;
      const now = Date.now();
      const prevCircuit = this.recoveryCircuitState.get(circuitKey);
      const withinWindow =
        prevCircuit && now - prevCircuit.lastAttemptAt < MuhoDaemon.RECOVERY_CIRCUIT_WINDOW_MS;
      const attempts = withinWindow ? prevCircuit.attempts : 0;
      if (attempts >= MuhoDaemon.RECOVERY_CIRCUIT_MAX_ATTEMPTS) {
        return {
          ok: false,
          status: 'circuit_open' as const,
          operator: existing,
          reason: reason ?? undefined,
          error:
            prevCircuit?.lastError ??
            'Operator exited repeatedly after auto-recovery; retry manually or start a fresh session.',
        };
      }

      this.recoveryCircuitState.set(circuitKey, {
        attempts: attempts + 1,
        lastAttemptAt: now,
        lastError: null,
      });

      try {
        const hadSessionBefore = Boolean(existing.sessionId);
        const launched = await this.launchOperatorTerminal(existing, {
          initialMissionId: options?.missionId,
          forceFresh: false,
          resetCircuit: false,
        });
        const resumed = Boolean(launched?.sessionId) || hadSessionBefore;
        return {
          ok: true,
          status: 'recovered' as const,
          operator: launched ?? existing,
          action: resumed ? ('resume' as const) : ('spawn' as const),
          reason: reason ?? undefined,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.recoveryCircuitState.set(circuitKey, {
          attempts: attempts + 1,
          lastAttemptAt: Date.now(),
          lastError: message,
        });
        return {
          ok: false,
          status: 'failed' as const,
          operator: existing,
          reason: reason ?? undefined,
          error: message,
        };
      }
    })();

    this.operatorRecoveryInflight.set(operatorId, run);
    try {
      return await run;
    } finally {
      if (this.operatorRecoveryInflight.get(operatorId) === run) {
        this.operatorRecoveryInflight.delete(operatorId);
      }
    }
  }

  private buildHonoApp(): Hono {
    const app = new Hono();

    // Baseline security headers & payload size caps on all API routes
    app.use('/api/*', async (c, next) => {
      const reqPath = c.req.path;
      const isAuthRoute = reqPath.startsWith('/api/auth/') || reqPath.startsWith('/api/ui/auth/');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('X-Frame-Options', 'DENY');
      c.header('Referrer-Policy', 'no-referrer');
      if (isAuthRoute) {
        c.header('Cache-Control', 'no-store');
      }
      const rawLen = c.req.header('content-length');
      if (rawLen) {
        const declared = Number.parseInt(rawLen, 10);
        if (Number.isFinite(declared) && declared >= 0) {
          if (isAuthRoute && declared > MAX_AUTH_BODY_BYTES) {
            return c.json(
              { error: { kind: 'payload_too_large', message: 'Auth request body exceeds 8 KiB limit' } },
              413,
            );
          }
          if (!isAuthRoute && !isBinaryUploadApiPath(reqPath) && declared > MAX_JSON_API_BODY_BYTES) {
            return c.json(
              { error: { kind: 'payload_too_large', message: 'JSON API request body exceeds 4 MiB limit' } },
              413,
            );
          }
        }
      }
      await next();
    });

    // 1) Web UI one-time bootstrap code -> HttpOnly; SameSite=Strict session cookie
    const issueBootstrapCookieHeader = (c: import('hono').Context): string => {
      const peerIp = this.requestPeerIps.get(c.req.raw) ?? null;
      const isHttps =
        c.req.url.startsWith('https://') ||
        (isLoopbackIp(peerIp) && c.req.header('x-forwarded-proto')?.toLowerCase() === 'https');
      // Under HTTPS remote browser login, mint a revocable client token instead of putting master uiToken in Cookie (ADR-0010 D2 §3)
      const sessionToken = isHttps
        ? this.auth.createClientToken({ name: 'Browser Session' }).token
        : undefined;
      return this.auth.buildSessionCookieHeader({ secure: isHttps, token: sessionToken });
    };

    const handleBootstrap = async (c: import('hono').Context) => {
      const origin = c.req.header('origin');
      if (origin && !this.auth.isOriginAllowed(origin)) {
        return c.json({ error: { kind: 'forbidden', message: 'Disallowed Origin' } }, 403);
      }
      const queryCode = c.req.query('code') ?? c.req.query('bootstrap');
      let bodyCode: string | undefined;
      if (!queryCode && c.req.method === 'POST') {
        try {
          const b = (await c.req.json()) as { code?: string };
          bodyCode = b.code;
        } catch {
          bodyCode = undefined;
        }
      }
      const code = queryCode ?? bodyCode ?? '';
      if (!this.auth.consumeBootstrapCode(code)) {
        return c.json(
          { error: { kind: 'unauthorized', message: 'Invalid or used bootstrap code' } },
          401,
        );
      }
      c.header('Set-Cookie', issueBootstrapCookieHeader(c));
      return c.json({ ok: true });
    };

    app.get('/api/auth/bootstrap', handleBootstrap);
    app.post('/api/auth/bootstrap', handleBootstrap);
    app.post('/api/ui/auth/bootstrap', handleBootstrap);

    // ADR-0010 D2: High-entropy one-time pairing exchange (real socket peer IP, rate-limited, 3-miss lockout, TLS/Tailscale/loopback enforced)
    app.post('/api/auth/pair', async (c) => {
      const origin = c.req.header('origin');
      if (origin && !this.auth.isOriginAllowed(origin)) {
        return c.json({ error: { kind: 'forbidden', message: 'Disallowed Origin' } }, 403);
      }
      let rawBytes: Uint8Array;
      try {
        rawBytes = await readBoundedBody(c, MAX_AUTH_BODY_BYTES);
      } catch {
        return c.json(
          { error: { kind: 'payload_too_large', message: 'Pairing request body exceeds 8 KiB limit' } },
          413,
        );
      }
      let body: {
        code?: unknown;
        client_name?: unknown;
        clientName?: unknown;
        client_machine_id?: unknown;
        clientMachineId?: unknown;
      } = {};
      if (rawBytes.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(rawBytes).toString('utf8')) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            body = parsed as typeof body;
          }
        } catch {
          body = {};
        }
      }
      const code = typeof body.code === 'string' ? body.code : '';
      const clientName =
        (typeof body.client_name === 'string' && body.client_name.trim()) ||
        (typeof body.clientName === 'string' && body.clientName.trim()) ||
        'Remote Client';
      const clientMachineId =
        (typeof body.client_machine_id === 'string' && body.client_machine_id.trim()) ||
        (typeof body.clientMachineId === 'string' && body.clientMachineId.trim()) ||
        null;
      const peerIp = this.requestPeerIps.get(c.req.raw) ?? null;
      const xffHeader = c.req.header('x-forwarded-for');
      const xRealIpHeader = c.req.header('x-real-ip');
      const hasForwardedFor = Boolean(xffHeader?.trim() || xRealIpHeader?.trim());
      // Only trust forwarded IP headers when the direct TCP peer is a local reverse proxy (loopback).
      // Use the rightmost X-Forwarded-For entry appended by the trusted proxy rather than client-spoofable leftmost hops.
      const forwardedClientIp = (() => {
        if (!isLoopbackIp(peerIp)) return null;
        if (xffHeader) {
          const hops = xffHeader
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          if (hops.length > 0) return hops[hops.length - 1];
        }
        return xRealIpHeader?.trim() || null;
      })();
      const clientIp = forwardedClientIp || peerIp || 'unknown';

      const result = this.auth.consumePairingCode({
        code,
        clientName,
        clientMachineId,
        clientIp,
        peerIp,
        requestUrl: c.req.url,
        forwardedProto: c.req.header('x-forwarded-proto'),
        hasForwardedFor,
        allowInsecureHttp: this.allowInsecureHttpPairing,
      });

      if (!result.ok) {
        return c.json({ error: { kind: result.kind, message: result.message } }, result.status);
      }

      return c.json({
        ok: true,
        token_id: result.tokenId,
        client_token: result.token,
        token: result.record,
        identity: this.identity,
      });
    });

    // 2) Auth + Origin guard for `/api/ui/*` and `/api/missions/*`
    const uiGuard: import('hono').MiddlewareHandler = async (c, next) => {
      const origin = c.req.header('origin');
      const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
      if (origin && !this.auth.isOriginAllowed(origin)) {
        return c.json(
          { error: { kind: 'forbidden', message: 'Cross-origin request blocked' } },
          403,
        );
      }

      // Explicitly block managed node tokens from calling Operator/UI management endpoints
      const authHeader = c.req.header('authorization');
      if (authHeader && this.auth.verifyNodeToken(authHeader)) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: 'Node token cannot access /api/ui/* Operator endpoints',
              hint: 'Use Group B /api/agent/* commands in Node mode',
            },
          },
          403,
        );
      }

      const authDetail = this.auth.verifyOperatorOrUiAuthDetail({
        cookieHeader: c.req.header('cookie'),
        authHeader,
      });
      if (!authDetail) {
        return c.json({ error: { kind: 'unauthorized', message: 'Authentication required' } }, 401);
      }
      c.set('operatorAuth' as never, authDetail as never);
      c.set('operatorId' as never, (authDetail.tokenId ?? 'local') as never);
      if (isMutation && authDetail.mode === 'cookie' && !this.auth.isOriginAllowed(origin, true)) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: 'Valid Origin header required for Cookie mutations',
            },
          },
          403,
        );
      }

      // SuperAgent identity is derived cryptographically from its scoped `msa1_*` token,
      // NEVER from the self-declared `X-Muho-Actor` header.
      const isSuperAgent = authDetail.role === 'superagent';
      if (isSuperAgent) {
        const p = c.req.path;
        // Block SuperAgent from minting/revoking operator tokens, creating pairing codes,
        // mutating Feishu/SuperAgent/daemon control-plane settings, or unpausing itself.
        if (
          p.includes('/server/tokens') ||
          p.endsWith('/server/pair') ||
          p.endsWith('/superagent/stop') ||
          p.endsWith('/superagent/resume') ||
          p.endsWith('/superagent/restart') ||
          (isMutation && p.endsWith('/superagent/config')) ||
          (isMutation && p.includes('/feishu')) ||
          (isMutation && p.endsWith('/system/restart')) ||
          (isMutation && p.endsWith('/files/write')) ||
          (isMutation && p.endsWith('/seen'))
        ) {
          return c.json(
            {
              error: {
                kind: 'forbidden',
                message: 'SuperAgent Router token cannot access Operator control-plane auth or lifecycle endpoints',
              },
            },
            403,
          );
        }
      }
      if (isMutation && isSuperAgent && this.superagent.paused) {
        return c.json({ error: { kind: 'conflict', message: 'Muho Bot 已暂停' } }, 409);
      }
      const routerAction =
        isSuperAgent && !c.req.path.endsWith('/send') && !c.req.path.includes('/superagent');
      const origins = routerAction
        ? this.superagent.toolOrigins(c.req.header('x-muho-origin-entry-ids')?.split(','))
        : [];
      if (routerAction && c.req.header('x-muho-origin-entry-ids') !== undefined && !origins.length) {
        return c.json({ error: { kind: 'invalid_params', message: 'Unknown or inactive Router origin' } }, 400);
      }
      await next();
      if (routerAction && c.res.status < 400) {
        this.observeSuperAgentApiCall(c.req.method, c.req.path, origins);
      }
    };

    app.use('/api/*', async (c, next) => {
      const reqPath = c.req.path;
      if (
        reqPath === '/api/auth/bootstrap' ||
        reqPath === '/api/ui/auth/bootstrap' ||
        reqPath === '/api/auth/pair' ||
        reqPath.startsWith('/api/agent/')
      ) {
        await next();
        return;
      }
      return uiGuard(c, next);
    });

    // 3) Node token auth guard for `/api/agent/*`
    app.use('/api/agent/*', async (c, next) => {
      const identity = this.auth.verifyNodeToken(c.req.header('authorization'));
      if (!identity) {
        return c.json(
          {
            error: {
              kind: 'unauthorized',
              message: 'Valid MUHO_NODE_TOKEN Bearer authorization required',
            },
          },
          401,
        );
      }
      const liveNode = this.store.getNodeRow(identity.missionId, identity.nodeId);
      if (!liveNode || (liveNode.tokenGeneration ?? 1) !== identity.generation) {
        return c.json(
          {
            error: {
              kind: 'unauthorized',
              message: 'Node token is no longer active (node removed, archived, or rotated)',
            },
          },
          401,
        );
      }
      c.set('agentIdentity' as never, identity as never);
      await next();
    });

    const gateError = (c: import('hono').Context, error: unknown) => {
      const status = error instanceof GateError ? error.status : 400;
      const kind =
        status === 403 ? 'forbidden' : status === 409 ? 'version_conflict' : 'invalid_params';
      return c.json(
        { error: { kind, message: error instanceof Error ? error.message : String(error) } },
        status,
      );
    };

    // Helper to register Operator/UI routes under both `/api/ui` and `/api` prefixes
    const memoryTools = new OpenVikingTools(this.hc);
    const registerUiRoutes = (prefix: string) => {
      app.get(`${prefix}/health`, async (c) => {
        const [hcStatus, machines, allTerminals] = await Promise.all([
          this.hc.serverStatus().catch(() => null),
          this.hc.machineList().catch(() => []),
          this.hc.terminalList({ all: true }).catch(() => []),
        ]);
        const herdrSpaces = this.discoverHerdrSpaces(allTerminals);
        const build = getMuhoBuildInfo();
        return c.json({
          ok: true,
          daemon: this.runtimeInfo
            ? {
                pid: this.runtimeInfo.pid,
                url: this.runtimeInfo.url,
                port: this.runtimeInfo.port,
                startedAt: this.runtimeInfo.startedAt,
                version: build.version,
                runtimeMode: this.runtimeMode,
                instanceId: this.daemonInstanceId,
              }
            : null,
          daemonInstanceId: this.daemonInstanceId,
          hc: hcStatus,
          machines,
          herdrSpaces,
          serverIdentity: this.identity,
          cwd: process.cwd() === '/' ? homedir() : process.cwd(),
          homeDir: homedir(),
        });
      });

      app.get(`${prefix}/system/info`, (c) => c.json(this.getSystemInfo()));

      // ADR-0014 D5 & Phase 2: Read-only loopback listening port discovery on Server or downstream Execution Machine
      app.get(`${prefix}/ports/listening`, async (c) => {
        const machine = (c.req.query('machine') ?? 'local').trim() || 'local';
        if (machine === 'local') {
          const excludePorts = new Set<number>();
          if (this.runtimeInfo?.port) {
            excludePorts.add(this.runtimeInfo.port);
          }
          const result = await listLocalListeningPorts(excludePorts);
          return c.json(result);
        }
        if (!isValidMachineName(machine)) {
          return c.json(
            {
              error: {
                kind: 'invalid_machine',
                message: `Invalid execution machine name "${machine}"`,
              },
            },
            400,
          );
        }
        const machines = await this.hc.machineList().catch(() => []);
        const found = machines.find((m) => m.name === machine);
        if (!found) {
          return c.json(
            {
              error: {
                kind: 'machine_not_found',
                message: `Execution machine "${machine}" not found`,
              },
            },
            404,
          );
        }
        if (found.state !== 'connected') {
          return c.json(
            {
              error: {
                kind: 'machine_offline',
                message: `Execution machine "${machine}" is currently ${found.state}`,
              },
            },
            503,
          );
        }
        const result = await listRemoteListeningPorts(this.hc, machine);
        return c.json(result);
      });

      // ADR-0010 D1/D2: Server identity, revocable client tokens, and pairing session management
      app.get(`${prefix}/server/identity`, (c) =>
        c.json({
          ok: true,
          identity: this.identity,
          headless: this.headless,
          publicUrl: this.runtimeInfo?.publicUrl ?? this.publicHubUrl ?? null,
        }),
      );

      app.get(`${prefix}/server/tokens`, (c) =>
        c.json({
          ok: true,
          tokens: this.auth.listClientTokens(),
        }),
      );

      app.post(`${prefix}/server/tokens`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          name?: unknown;
          client_machine_id?: unknown;
          clientMachineId?: unknown;
        };
        const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Remote Client';
        const clientMachineId =
          (typeof body.client_machine_id === 'string' && body.client_machine_id.trim()) ||
          (typeof body.clientMachineId === 'string' && body.clientMachineId.trim()) ||
          null;
        const created = this.auth.createClientToken({ name, clientMachineId });
        return c.json(
          {
            ok: true,
            token_id: created.id,
            client_token: created.token,
            token: created.record,
            identity: this.identity,
          },
          201,
        );
      });

      app.delete(`${prefix}/server/tokens/:tokenId`, (c) => {
        const tokenId = c.req.param('tokenId');
        const revoked = this.revokeClientTokenAndDisconnect(tokenId);
        if (!revoked) {
          return c.json(
            { error: { kind: 'not_found', message: `Active client token "${tokenId}" not found` } },
            404,
          );
        }
        return c.json({ ok: true, token_id: tokenId, revoked: true });
      });

      app.post(`${prefix}/server/pair`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          public_url?: unknown;
          publicUrl?: unknown;
          tls_sha256?: unknown;
          ttl_sec?: unknown;
        };
        const fallbackUrl =
          this.runtimeInfo?.publicUrl ??
          this.publicHubUrl ??
          this.runtimeInfo?.url ??
          `http://${this.host === '0.0.0.0' ? '127.0.0.1' : this.host}:3721`;
        const publicUrl =
          (typeof body.public_url === 'string' && body.public_url.trim()) ||
          (typeof body.publicUrl === 'string' && body.publicUrl.trim()) ||
          fallbackUrl;
        const tlsSha256 =
          typeof body.tls_sha256 === 'string' && body.tls_sha256.trim()
            ? body.tls_sha256.trim()
            : undefined;
        const ttlMs =
          typeof body.ttl_sec === 'number' && Number.isFinite(body.ttl_sec)
            ? body.ttl_sec * 1000
            : undefined;
        try {
          const session = this.auth.createPairingSession({
            publicUrl,
            serverId: this.identity.server_id,
            displayName: this.identity.display_name,
            tlsSha256,
            ttlMs,
          });
          return c.json({
            ok: true,
            pairing_uri: session.pairingUri,
            code: session.code,
            expires_at: session.expiresAt,
            identity: this.identity,
          });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_argument',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.get(`${prefix}/system/hc/check`, async (c) => {
        const force = c.req.query('force') === 'true' || c.req.query('force') === '1';
        const result = await this.hcUpdater.checkForUpdates({ force });
        if (force) {
          this.broadcastGlobalEvent({ type: 'system.hc_update_status', status: result });
        }
        return c.json(result);
      });

      app.post(`${prefix}/system/hc/update`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          version?: unknown;
          force?: unknown;
          syncRemotes?: unknown;
        };
        try {
          const res = await this.hcUpdater.updateLocal({
            version:
              typeof body.version === 'string' && body.version.trim()
                ? body.version.trim()
                : undefined,
            force: body.force === true,
            syncRemotes: body.syncRemotes === true,
          });
          void this.hcUpdater
            .checkForUpdates({ force: false })
            .then((status) => {
              this.broadcastGlobalEvent({ type: 'system.hc_update_status', status });
            })
            .catch(() => {});
          return c.json(res);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const status = message.includes('already in progress') ? 409 : 500;
          return c.json(
            { error: { kind: status === 409 ? 'conflict' : 'hc_update_failed', message } },
            status,
          );
        }
      });

      app.post(`${prefix}/system/hc/restart`, async (c) => {
        try {
          const res = await this.hcUpdater.restartLocal();
          return c.json(res);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return c.json({ error: { kind: 'hc_restart_failed', message } }, 500);
        }
      });

      app.get(`${prefix}/system/harnesses/check`, async (c) => {
        const force = c.req.query('force') === 'true' || c.req.query('force') === '1';
        await this.harnessUpdater.probeLocalHarnesses({ force });
        const runtimeByClient = await this.collectLocalHarnessRuntimeInfo();
        const result = await this.harnessUpdater.checkForUpdates({
          force,
          runtimeByClient,
        });
        if (force) {
          this.broadcastGlobalEvent({ type: 'system.harness_update_status', status: result });
        }
        return c.json(result);
      });

      app.post(`${prefix}/system/harnesses/:client/update`, async (c) => {
        const rawClient = c.req.param('client');
        const parsedClient = HarnessClientSchema.safeParse(rawClient);
        if (!parsedClient.success) {
          return c.json(
            { error: { kind: 'invalid_argument', message: `Unsupported harness "${rawClient}"` } },
            400,
          );
        }
        const client = parsedClient.data;
        try {
          const result = await this.harnessUpdater.updateHarness(client, {
            resolveRuntimeAfter: async () => {
              const runtimeByClient = await this.collectLocalHarnessRuntimeInfo();
              return runtimeByClient[client] ?? { runningNodeCount: 0, staleNodes: [] };
            },
          });
          return c.json(result, result.ok ? 200 : 500);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const status = message.includes('already in progress')
            ? 409
            : message.includes('not installed')
              ? 400
              : 500;
          return c.json(
            {
              error: {
                kind:
                  status === 409
                    ? 'conflict'
                    : status === 400
                      ? 'not_installed'
                      : 'harness_update_failed',
                message,
              },
            },
            status,
          );
        }
      });

      app.post(`${prefix}/system/harnesses/:client/refresh-nodes`, async (c) => {
        const rawClient = c.req.param('client');
        const parsedClient = HarnessClientSchema.safeParse(rawClient);
        if (!parsedClient.success) {
          return c.json(
            { error: { kind: 'invalid_argument', message: `Unsupported harness "${rawClient}"` } },
            400,
          );
        }
        const client = parsedClient.data;
        const body = (await c.req.json().catch(() => ({}))) as {
          includeWorking?: unknown;
          nodes?: Array<{
            kind?: unknown;
            missionId?: unknown;
            nodeId?: unknown;
          }>;
        };
        const includeWorking = body.includeWorking === true;
        const runtimeByClient = await this.collectLocalHarnessRuntimeInfo();
        const allStale = runtimeByClient[client]?.staleNodes ?? [];
        const requested = Array.isArray(body.nodes) && body.nodes.length > 0 ? body.nodes : null;
        const targets = requested
          ? allStale.filter((s) =>
              requested.some(
                (r) =>
                  r.kind === s.kind &&
                  (s.kind === 'superagent' ||
                    (r.missionId === s.missionId && r.nodeId === s.nodeId)),
              ),
            )
          : allStale.filter((s) => includeWorking || s.status !== 'working');

        const results: Array<{
          kind: 'node' | 'superagent';
          missionId: string | null;
          nodeId: string;
          ok: boolean;
          error?: string;
        }> = [];
        for (const t of targets) {
          try {
            if (t.kind === 'superagent') {
              const row = this.superagent.ensureOperatorRow();
              await this.launchOperatorTerminal(row, { forceFresh: false, resetCircuit: true });
              const saState = await this.superagent.getRuntimeState(
                this.recentOperatorLaunchAt.get(SUPERAGENT_OPERATOR_ID),
              );
              this.broadcastSuperAgentEvent({ type: 'superagent.state', state: saState });
              results.push({ kind: 'superagent', missionId: null, nodeId: t.nodeId, ok: true });
            } else if (t.missionId) {
              const res = await this.restartOrResumeNode(t.missionId, t.nodeId, {
                forceFresh: false,
              });
              this.store.appendEvent({
                missionId: t.missionId,
                actorNode: 'operator:web',
                targetNode: t.nodeId,
                kind: 'node.resumed',
                payload: {
                  address: res.address,
                  sessionId: res.sessionId,
                  action: res.action,
                  reason: 'harness_upgrade_refresh',
                },
              });
              this.broadcastMissionEvent(t.missionId, {
                type: 'node.resumed',
                nodeId: t.nodeId,
                address: res.address,
              });
              results.push({ kind: 'node', missionId: t.missionId, nodeId: t.nodeId, ok: true });
            }
          } catch (err) {
            results.push({
              kind: t.kind,
              missionId: t.missionId,
              nodeId: t.nodeId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        const skippedWorkingCount = requested
          ? 0
          : allStale.filter((s) => !includeWorking && s.status === 'working').length;
        return c.json({
          ok: results.every((r) => r.ok),
          client,
          refreshed: results.filter((r) => r.ok).length,
          failed: results.filter((r) => !r.ok).length,
          skippedWorkingCount,
          results,
        });
      });

      app.get(`${prefix}/system/update/status`, (c) => c.json(this.updater.getStatus()));

      app.post(`${prefix}/system/update/check`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { force?: unknown };
        const status = await this.updater.checkForUpdates({ force: body.force === true });
        return c.json(status);
      });

      app.put(`${prefix}/system/update/config`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          autoCheck?: unknown;
          channel?: unknown;
          skippedVersion?: unknown;
        };
        const status = this.updater.updateConfig({
          ...(typeof body.autoCheck === 'boolean' ? { autoCheck: body.autoCheck } : {}),
          ...(body.channel === 'stable' || body.channel === 'prerelease'
            ? { channel: body.channel as UpdateChannel }
            : {}),
          ...(body.skippedVersion === null || typeof body.skippedVersion === 'string'
            ? { skippedVersion: body.skippedVersion }
            : {}),
        });
        return c.json(status);
      });

      app.post(`${prefix}/system/update/apply`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          version?: unknown;
          wait?: unknown;
        };
        try {
          const wait = body.wait === true;
          const status = await this.updater.startApplyUpdate({
            version: typeof body.version === 'string' ? body.version.trim() : undefined,
            waitForCompletion: wait,
          });
          return c.json(status, wait ? 200 : 202);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return c.json(
            { error: { kind: 'update_failed', message }, status: this.updater.getStatus() },
            400,
          );
        }
      });

      app.get(`${prefix}/system/notifications`, (c) => c.json(this.notifications.getStatus()));

      app.put(`${prefix}/system/notifications`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          enabled?: unknown;
          sound?: unknown;
          events?: Record<string, unknown>;
        };
        const ev = body.events && typeof body.events === 'object' ? body.events : undefined;
        const status = this.notifications.updateConfig({
          ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
          ...(typeof body.sound === 'string' ? { sound: body.sound } : {}),
          ...(ev
            ? {
                events: {
                  ...(typeof ev.nodeCompleted === 'boolean'
                    ? { nodeCompleted: ev.nodeCompleted }
                    : {}),
                  ...(typeof ev.nodeBlocked === 'boolean' ? { nodeBlocked: ev.nodeBlocked } : {}),
                  ...(typeof ev.nodeError === 'boolean' ? { nodeError: ev.nodeError } : {}),
                  ...(typeof ev.inboxCreated === 'boolean'
                    ? { inboxCreated: ev.inboxCreated }
                    : {}),
                  ...(typeof ev.operatorCompleted === 'boolean'
                    ? { operatorCompleted: ev.operatorCompleted }
                    : {}),
                },
              }
            : {}),
        });
        return c.json(status);
      });

      app.post(`${prefix}/system/notifications/test`, async (c) => {
        const result = await this.notifications.sendTestNotification();
        return c.json({ ...result, status: this.notifications.getStatus() });
      });

      app.post(`${prefix}/system/daemon/restart`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
        const reason =
          typeof body.reason === 'string' && body.reason.trim()
            ? body.reason.trim()
            : 'operator_requested';
        const oldPid = this.runtimeInfo?.pid ?? process.pid;
        const oldStartedAt = this.runtimeInfo?.startedAt ?? Date.now();
        if (this.restartScheduled) {
          return c.json(
            {
              ok: true,
              restarting: true,
              alreadyScheduled: true,
              runtimeMode: this.runtimeMode,
              oldPid,
              oldStartedAt,
            },
            202,
          );
        }
        this.restartScheduled = true;
        this.broadcastGlobalEvent({
          type: 'daemon.restarting',
          reason,
          oldPid,
          oldStartedAt,
        });
        if (this.onRestartRequested) {
          const timer = setTimeout(() => {
            void Promise.resolve(this.onRestartRequested?.({ reason })).catch(() => {});
          }, 120);
          if (typeof timer.unref === 'function') timer.unref();
        }
        return c.json(
          {
            ok: true,
            restarting: true,
            runtimeMode: this.runtimeMode,
            oldPid,
            oldStartedAt,
          },
          202,
        );
      });

      app.get(`${prefix}/hc/terminals`, async (c) => {
        const machineFilter = c.req.query('machine')?.trim() || '';
        const spaceFilter = c.req.query('space')?.trim() || '';
        const tagFilter = c.req.query('tag')?.trim().toLowerCase() || '';
        const unmanagedOnly = c.req.query('unmanaged_only') === 'true';
        const includeAll = c.req.query('all') === 'true';

        const rawTerminals = await this.hc.terminalList({ all: includeAll }).catch(() => []);
        const herdrSpaces = this.discoverHerdrSpaces(rawTerminals);
        let terminals = rawTerminals.map((t) => this.parseHcTerminalView(t));
        if (!includeAll) {
          terminals = terminals.filter((t) => t.state === 'live');
        }
        if (machineFilter) {
          terminals = terminals.filter((t) => t.machine === machineFilter);
        }
        if (spaceFilter) {
          terminals = terminals.filter(
            (t) => t.herdrSpaceName === spaceFilter || t.herdrSpaceId === spaceFilter,
          );
        }
        if (tagFilter) {
          terminals = terminals.filter((t) => {
            const haystack = [t.herdrTag, t.title, t.where, t.name, t.address]
              .filter((v): v is string => typeof v === 'string' && v.length > 0)
              .join(' ')
              .toLowerCase();
            return haystack.includes(tagFilter);
          });
        }
        if (unmanagedOnly) {
          terminals = terminals.filter((t) => !t.managedBy);
        }
        terminals.sort((a, b) => {
          const aManaged = a.managedBy ? 1 : 0;
          const bManaged = b.managedBy ? 1 : 0;
          if (aManaged !== bManaged) return aManaged - bManaged;
          const spaceCmp = (a.herdrSpaceName ?? '~').localeCompare(b.herdrSpaceName ?? '~');
          if (spaceCmp !== 0) return spaceCmp;
          return a.address.localeCompare(b.address);
        });

        return c.json({ terminals, herdrSpaces });
      });

      app.get(`${prefix}/auth/me`, (c) => c.json({ ok: true, mode: 'operator' }));

      app.post(`${prefix}/auth/bootstrap-code`, (c) => {
        const code = this.auth.createBootstrapCode();
        return c.json({ ok: true, code });
      });

      app.post(`${prefix}/clipboard`, async (c) => {
        if (this.headless) {
          return c.json(
            {
              error: {
                kind: 'headless_mode',
                message: 'Clipboard endpoint is disabled in --headless Server mode',
                hint: 'Copy directly on the local Muho Desktop client instead',
              },
            },
            400,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
        if (typeof body.text !== 'string') {
          return c.json(
            { error: { kind: 'invalid_argument', message: 'text must be a string' } },
            400,
          );
        }
        const payload = Buffer.from(body.text, 'utf8');
        if (payload.byteLength > 2 * 1024 * 1024) {
          return c.json(
            {
              error: { kind: 'invalid_argument', message: 'clipboard payload exceeds 2 MiB limit' },
            },
            413,
          );
        }

        const commands: string[][] =
          process.platform === 'darwin'
            ? [['pbcopy']]
            : process.platform === 'win32'
              ? [[
                  'powershell.exe', '-NoProfile', '-NonInteractive', '-STA', '-Command',
                  '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd()) -ErrorAction Stop',
                ]]
              : [
                  ['wl-copy'],
                  ['xclip', '-selection', 'clipboard'],
                  ['xsel', '--clipboard', '--input'],
                ];

        let lastError = 'No clipboard utility available';
        for (const cmd of commands) {
          try {
            const proc = Bun.spawn(cmd, {
              stdin: new Blob([payload]),
              stdout: 'ignore',
              stderr: 'pipe',
            });
            const [exitCode, stderrText] = await Promise.all([
              proc.exited,
              new Response(proc.stderr).text(),
            ]);
            if (exitCode === 0) {
              return c.json({ ok: true, bytes: payload.byteLength });
            }
            lastError = stderrText.trim() || `${cmd[0]} exited with code ${exitCode}`;
          } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
          }
        }
        return c.json({ error: { kind: 'io', message: lastError } }, 500);
      });

      app.post(`${prefix}/open`, async (c) => {
        if (this.headless) {
          return c.json(
            {
              error: {
                kind: 'headless_mode',
                message: 'Server-side open endpoint is disabled in --headless Server mode',
                hint: 'Open URLs and local paths on the Muho Desktop client',
              },
            },
            400,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as {
          target?: unknown;
          fallbackTarget?: unknown;
          cwd?: unknown;
          machine?: unknown;
        };
        if (typeof body.target !== 'string') {
          return c.json(
            { error: { kind: 'invalid_argument', message: 'target must be a string' } },
            400,
          );
        }
        try {
          const resolved = resolveOpenTarget(
            {
              target: body.target,
              fallbackTarget:
                typeof body.fallbackTarget === 'string' ? body.fallbackTarget : undefined,
              cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
              machine: typeof body.machine === 'string' ? body.machine : undefined,
            },
            {
              homeDir: this.localHomeDir,
              defaultBaseDir:
                process.cwd() === '/' ? (this.localHomeDir ?? homedir()) : process.cwd(),
            },
          );
          if (this.externalOpener) {
            await this.externalOpener(resolved);
          } else {
            await openExternalTarget(resolved);
          }
          return c.json({
            ok: true,
            kind: resolved.kind,
            opened: resolved.display,
            ...(resolved.kind === 'path' && resolved.line !== undefined
              ? { line: resolved.line }
              : {}),
            ...(resolved.kind === 'path' && resolved.column !== undefined
              ? { column: resolved.column }
              : {}),
          });
        } catch (err) {
          if (err instanceof OpenTargetError) {
            return c.json({ error: { kind: err.kind, message: err.message } }, err.status);
          }
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            500,
          );
        }
      });

      app.get(`${prefix}/fs/dirs`, async (c) => {
        const machine = (c.req.query('machine') ?? 'local').trim() || 'local';
        const rawPath = (c.req.query('path') ?? '').trim();
        const showHidden = c.req.query('hidden') === 'true';

        if (machine === 'local') {
          const requestedTarget = this.resolveLocalWorkspacePath(rawPath || homedir());
          let target = requestedTarget;
          let fallbackFrom: string | null = null;

          const checkLocalDirAccess = (dirPath: string): 'ok' | 'permission_denied' | 'not_dir' => {
            try {
              const st = statSync(dirPath);
              if (!st.isDirectory()) return 'not_dir';
              accessSync(dirPath, fsConstants.R_OK | fsConstants.X_OK);
              return 'ok';
            } catch (err) {
              const code = (err as NodeJS.ErrnoException)?.code;
              if (code === 'EACCES' || code === 'EPERM') return 'permission_denied';
              return 'not_dir';
            }
          };

          const initialStatus = checkLocalDirAccess(target);
          if (initialStatus === 'permission_denied') {
            return c.json(
              {
                error: {
                  kind: 'permission_denied',
                  message: `无权限访问目录 "${target}"`,
                  path: target,
                },
              },
              403,
            );
          }

          if (initialStatus !== 'ok') {
            // Walk up to nearest existing parent directory, falling back to homedir
            let cursor = dirname(target);
            while (cursor !== target) {
              const st = checkLocalDirAccess(cursor);
              if (st === 'permission_denied') {
                return c.json(
                  {
                    error: {
                      kind: 'permission_denied',
                      message: `无权限访问目录 "${requestedTarget}"（受限于 "${cursor}"）`,
                      path: requestedTarget,
                    },
                  },
                  403,
                );
              }
              if (st === 'ok') break;
              target = cursor;
              cursor = dirname(cursor);
            }
            if (cursor === '/' && requestedTarget !== '/') {
              target = homedir();
            } else {
              target = checkLocalDirAccess(cursor) === 'ok' ? cursor : homedir();
            }
            if (rawPath && target !== requestedTarget) {
              fallbackFrom = requestedTarget;
            }
          }

          try {
            const entries = readdirSync(target, { withFileTypes: true });
            const dirs: Array<{ name: string; path: string; accessible: boolean }> = [];
            for (const entry of entries) {
              if (!showHidden && entry.name.startsWith('.')) continue;
              const fullPath = join(target, entry.name);
              let isDir = entry.isDirectory();
              if (!isDir && entry.isSymbolicLink()) {
                try {
                  isDir = statSync(fullPath).isDirectory();
                } catch {
                  isDir = false;
                }
              }
              if (isDir) {
                let accessible = true;
                try {
                  accessSync(fullPath, fsConstants.R_OK | fsConstants.X_OK);
                } catch {
                  accessible = false;
                }
                dirs.push({ name: entry.name, path: fullPath, accessible });
              }
            }
            dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
            const parentDir = dirname(target);
            return c.json({
              machine: 'local',
              path: target,
              parent: parentDir !== target ? parentDir : null,
              home: homedir(),
              dirs,
              ...(fallbackFrom ? { fallback_from: fallbackFrom } : {}),
            });
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === 'EACCES' || code === 'EPERM') {
              return c.json(
                {
                  error: {
                    kind: 'permission_denied',
                    message: `无权限访问目录 "${target}"`,
                    path: target,
                  },
                },
                403,
              );
            }
            return c.json(
              {
                error: {
                  kind: 'io',
                  message: err instanceof Error ? err.message : String(err),
                },
              },
              400,
            );
          }
        }

        // Remote machine directory listing via hc machine.exec
        try {
          const requested = rawPath || '~';
          const hiddenFlag = showHidden ? '1' : '0';
          const script = [
            't="$1"; h="$2"',
            'case "$t" in "~") t="$HOME";; "~/"*) t="$HOME/$(printf %s "$t" | cut -c3-)";; esac',
            'orig="$t"',
            'fallback=""',
            'if [ -d "$orig" ]; then',
            '  if ! cd "$orig" 2>/dev/null || [ ! -r . ]; then',
            '    echo "---ERR---"',
            '    echo "permission_denied"',
            '    printf "%s\\n" "$orig"',
            '    exit 0',
            '  fi',
            'else',
            '  cur="$orig"',
            '  while [ -n "$cur" ] && [ "$cur" != "/" ] && [ ! -d "$cur" ]; do cur=$(dirname "$cur"); done',
            '  if [ -d "$cur" ] && { [ ! -x "$cur" ] || [ ! -r "$cur" ]; }; then',
            '    echo "---ERR---"',
            '    echo "permission_denied"',
            '    printf "%s\\n" "$orig"',
            '    printf "%s\\n" "$cur"',
            '    exit 0',
            '  fi',
            '  if [ "$cur" = "/" ] && [ "$orig" != "/" ]; then cur="$HOME"; fi',
            '  if [ ! -d "$cur" ]; then cur="$HOME"; fi',
            '  if ! cd "$cur" 2>/dev/null || [ ! -r . ]; then',
            '    echo "---ERR---"',
            '    echo "permission_denied"',
            '    printf "%s\\n" "$cur"',
            '    exit 0',
            '  fi',
            '  fallback="$orig"',
            'fi',
            'pwd -P',
            'echo "---HOME---"',
            'printf "%s\\n" "$HOME"',
            'if [ -n "$fallback" ]; then echo "---FALLBACK---"; printf "%s\\n" "$fallback"; fi',
            'echo "---DIRS---"',
            'for d in * .*; do',
            '  [ "$d" = "." ] || [ "$d" = ".." ] && continue',
            '  [ "$h" != "1" ] && case "$d" in .*) continue;; esac',
            '  if [ -d "$d" ]; then',
            '    if [ -r "$d" ] && [ -x "$d" ]; then acc=1; else acc=0; fi',
            '    printf "%s\\t%s\\n" "$acc" "$d"',
            '  fi',
            'done',
          ].join('\n');
          const execRes = await this.hc.machineExec({
            on: machine,
            argv: ['sh', '-c', script, 'muho-dirs', requested, hiddenFlag],
            timeout: 10,
          });
          const decodedStdout = execRes.stdout
            ? Buffer.from(execRes.stdout, 'base64').toString('utf8')
            : '';
          const decodedStderr = execRes.stderr
            ? Buffer.from(execRes.stderr, 'base64').toString('utf8').trim()
            : '';
          if (
            execRes.timed_out ||
            (execRes.code !== 0 &&
              !decodedStdout.includes('---DIRS---') &&
              !decodedStdout.includes('---ERR---'))
          ) {
            return c.json(
              {
                error: {
                  kind: execRes.timed_out ? 'timeout' : 'io',
                  message: execRes.timed_out
                    ? `Timed out listing directories on "${machine}"`
                    : decodedStderr ||
                      `Failed to list directories on "${machine}" (exit ${String(execRes.code)})`,
                },
              },
              execRes.timed_out ? 504 : 503,
            );
          }
          const lines = decodedStdout.split(/\r?\n/);
          const errIdx = lines.indexOf('---ERR---');
          if (errIdx !== -1) {
            const errKind = (lines[errIdx + 1] ?? '').trim() || 'permission_denied';
            const deniedPath = (lines[errIdx + 2] ?? requested).trim();
            const blockedParent = (lines[errIdx + 3] ?? '').trim();
            const msg =
              blockedParent && blockedParent !== deniedPath
                ? `无权限访问远端目录 "${deniedPath}"（受限于 "${blockedParent}"）`
                : `无权限访问远端目录 "${deniedPath}"`;
            return c.json(
              {
                error: {
                  kind: errKind,
                  message: msg,
                  path: deniedPath,
                },
              },
              403,
            );
          }
          const homeIdx = lines.indexOf('---HOME---');
          const fallbackIdx = lines.indexOf('---FALLBACK---');
          const dirsIdx = lines.indexOf('---DIRS---');
          const resolvedPath = (lines[0] ?? '').trim() || '/';
          const remoteHome =
            homeIdx !== -1 && lines[homeIdx + 1] ? lines[homeIdx + 1].trim() : null;
          const fallbackFrom =
            fallbackIdx !== -1 && lines[fallbackIdx + 1] ? lines[fallbackIdx + 1].trim() : null;
          const rawDirNames =
            dirsIdx !== -1 ? lines.slice(dirsIdx + 1).filter((l) => l.length > 0) : [];
          const dirs = rawDirNames
            .map((line) => {
              const tabIdx = line.indexOf('\t');
              if (tabIdx !== -1) {
                const accFlag = line.slice(0, tabIdx);
                const name = line.slice(tabIdx + 1);
                return { name, accessible: accFlag !== '0' };
              }
              return { name: line, accessible: true };
            })
            .filter((entry) => entry.name.length > 0)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
            .map(({ name, accessible }) => ({
              name,
              path: resolvedPath === '/' ? `/${name}` : `${resolvedPath}/${name}`,
              accessible,
            }));
          const parentDir =
            resolvedPath === '/'
              ? null
              : resolvedPath.replace(/\/+$/, '').replace(/\/[^/]+$/, '') || '/';
          return c.json({
            machine,
            path: resolvedPath,
            parent: parentDir !== resolvedPath ? parentDir : null,
            home: remoteHome,
            dirs,
            ...(rawPath && fallbackFrom && fallbackFrom !== resolvedPath
              ? { fallback_from: fallbackFrom }
              : {}),
          });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'machine_offline',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            503,
          );
        }
      });

      app.post(`${prefix}/fs/dirs`, async (c) => {
        const body = await c.req.json<Record<string, unknown>>().catch(() => null);
        const { machine, parent, name } = body ?? {};
        if (typeof machine !== 'string' || !isValidMachineName(machine)) {
          return c.json({ error: { kind: 'invalid_machine', message: '请选择运行机器' } }, 400);
        }
        if (
          typeof parent !== 'string' ||
          !(machine === 'local' ? isAbsolute(parent) : posix.isAbsolute(parent)) ||
          /\p{Cc}/u.test(parent) ||
          parent.split(/[\\/]/).includes('..')
        ) {
          return c.json({ error: { kind: 'invalid_argument', message: '请重新选择父目录' } }, 400);
        }
        if (
          typeof name !== 'string' ||
          !name ||
          name !== name.trim() ||
          name === '.' ||
          name === '..' ||
          /[\/\\\p{Cc}]/u.test(name)
        ) {
          return c.json(
            {
              error: {
                kind: 'invalid_argument',
                message: '请输入单个目录名，不能使用 .、..、路径分隔符、控制字符或首尾空格',
              },
            },
            400,
          );
        }

        // Use the exact parent shown in the picker. Only browsing may fall back to an ancestor.
        const path = machine === 'local' ? join(parent, name) : posix.join(parent, name);
        let code: string | undefined;
        if (machine === 'local') {
          try {
            mkdirSync(path);
            return c.json({ machine, path }, 201);
          } catch (err) {
            code = (err as NodeJS.ErrnoException).code;
          }
        } else {
          try {
            // Pass paths as positional arguments and classify failures independently of locale.
            const script = [
              'mkdir "$2" && exit 0',
              'if [ -e "$2" ] || [ -L "$2" ]; then echo EEXIST',
              'elif [ ! -d "$1" ]; then echo ENOENT',
              'elif [ ! -w "$1" ] || [ ! -x "$1" ]; then echo EACCES',
              'fi',
              'exit 1',
            ].join('\n');
            const result = await this.hc.machineExec({
              on: machine,
              argv: ['sh', '-c', script, 'muho-mkdir', parent, path],
              timeout: 10,
            });
            if (result.timed_out) {
              return c.json(
                { error: { kind: 'timeout', message: '创建目录超时，请刷新目录后确认结果' } },
                504,
              );
            }
            if (result.code === 0 && !result.signal) return c.json({ machine, path }, 201);
            code = Buffer.from(result.stdout ?? '', 'base64').toString('utf8').trim();
          } catch {
            return c.json(
              { error: { kind: 'machine_offline', message: `无法连接运行机器「${machine}」` } },
              503,
            );
          }
        }
        if (code === 'EEXIST') {
          return c.json(
            { error: { kind: 'already_exists', message: '已有同名文件或目录，请换个名称' } },
            409,
          );
        }
        if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
          return c.json(
            { error: { kind: 'permission_denied', message: '无权限在此处创建目录' } },
            403,
          );
        }
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return c.json({ error: { kind: 'not_found', message: '父目录已失效，请重新选择' } }, 404);
        }
        return c.json(
          { error: { kind: 'io', message: '创建目录失败，请检查目录名和磁盘空间' } },
          500,
        );
      });

      app.get(`${prefix}/fs/image`, async (c) => {
        const machine = (c.req.query('machine') ?? 'local').trim() || 'local';
        const rawPath = (c.req.query('path') ?? '').trim();
        if (!rawPath) {
          return c.json(
            {
              error: {
                kind: 'invalid_argument',
                message: 'Missing required `path` query parameter',
              },
            },
            400,
          );
        }
        if (machine === 'local') {
          if (!isAbsolute(rawPath)) {
            return c.json(
              { error: { kind: 'invalid_argument', message: 'Image path must be absolute' } },
              400,
            );
          }
          try {
            const st = statSync(rawPath);
            if (!st.isFile()) {
              return c.json(
                { error: { kind: 'not_found', message: 'Target path is not a regular file' } },
                404,
              );
            }
            if (st.size > MAX_FS_IMAGE_BYTES) {
              return c.json(
                { error: { kind: 'payload_too_large', message: 'Image exceeds 16 MiB limit' } },
                413,
              );
            }
            const bytes = readFileSync(rawPath);
            const mime = detectImageMime(bytes);
            if (!mime) {
              return c.json(
                {
                  error: {
                    kind: 'unsupported_media_type',
                    message: 'File is not a supported image format',
                  },
                },
                415,
              );
            }
            return new Response(bytes, {
              status: 200,
              headers: {
                'Content-Type': mime,
                'Cache-Control': 'private, max-age=60',
                'X-Content-Type-Options': 'nosniff',
              },
            });
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            const status =
              code === 'ENOENT' ? 404 : code === 'EACCES' || code === 'EPERM' ? 403 : 500;
            return c.json(
              {
                error: {
                  kind: status === 404 ? 'not_found' : status === 403 ? 'permission_denied' : 'io',
                  message: err instanceof Error ? err.message : String(err),
                },
              },
              status,
            );
          }
        }

        if (!rawPath.startsWith('/')) {
          return c.json(
            { error: { kind: 'invalid_argument', message: 'Remote image path must be absolute' } },
            400,
          );
        }
        try {
          const execRes = await this.hc.machineExec({
            on: machine,
            argv: ['cat', rawPath],
            timeout: 10,
          });
          if (execRes.code !== 0) {
            const stderr = Buffer.from(execRes.stderr ?? '', 'base64')
              .toString('utf8')
              .trim();
            const status = /permission denied/i.test(stderr) ? 403 : 404;
            return c.json(
              {
                error: {
                  kind: status === 403 ? 'permission_denied' : 'not_found',
                  message: stderr || `Failed to read remote image "${rawPath}"`,
                },
              },
              status,
            );
          }
          if (execRes.truncated) {
            return c.json(
              {
                error: {
                  kind: 'payload_too_large',
                  message: 'Remote image exceeds transfer limit',
                },
              },
              413,
            );
          }
          const bytes = Buffer.from(execRes.stdout ?? '', 'base64');
          if (bytes.length > MAX_FS_IMAGE_BYTES) {
            return c.json(
              {
                error: { kind: 'payload_too_large', message: 'Remote image exceeds 16 MiB limit' },
              },
              413,
            );
          }
          const mime = detectImageMime(bytes);
          if (!mime) {
            return c.json(
              {
                error: {
                  kind: 'unsupported_media_type',
                  message: 'Remote file is not a supported image format',
                },
              },
              415,
            );
          }
          return new Response(bytes, {
            status: 200,
            headers: {
              'Content-Type': mime,
              'Cache-Control': 'private, max-age=60',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        } catch (err) {
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            502,
          );
        }
      });

      app.get(`${prefix}/missions`, async (c) => {
        const liveTerms = await this.listMissionTerminals().catch(() => null);
        const snapshots = this.store.listVisibleMissions()
          .map((r) =>
            this.buildMissionSnapshot(r.id, liveTerms ?? [], { liveQueried: liveTerms !== null }),
          )
          .filter((snapshot) => snapshot !== null);
        const base = c.req.query('sync');
        if (base === undefined) {
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), { missions: snapshots });
        }
        // A stateless cursor per list position. Include identity in every digest so
        // reordering, deletion and Server restarts always replace the entire slot.
        const cursors = base.split(',');
        const changes = snapshots.map((snapshot, index) => {
          const previous = cursors[index]?.split('.');
          const patch: Record<string, unknown> = {};
          const identity = [this.daemonInstanceId, snapshot.mission.id];
          const hashes = Object.entries(snapshot).map(([key, value], field) => {
            const hash = Bun.hash(JSON.stringify([identity, key, value])).toString(36);
            if (previous?.[field] !== hash) patch[key] = value;
            return hash;
          });
          const cursor = hashes.join('.');
          return cursor === cursors[index] ? null : { cursor, patch };
        });
        return this.jsonResponseWithCompression(c.req.header('accept-encoding'), { changes }, {
          'Cache-Control': 'private, no-store',
        });
      });

      app.get(`${prefix}/archived-missions`, (c) => {
        return c.json({ missions: this.store.listArchivedMissions() });
      });

      for (const action of ['archive', 'restore'] as const) {
        app.post(`${prefix}/missions/:id/${action}`, (c) => {
          if (isSuperAgentRequest(c)) {
            return c.json({ error: { kind: 'forbidden', message: 'Operator access required' } }, 403);
          }
          const id = c.req.param('id');
          const archived = action === 'archive';
          const actor = sanitizeOperatorSender(null, false, c.req.header('x-muho-actor'));
          const changed = this.store.db.transaction(() => {
            const result = this.store.setMissionArchived(id, archived, actor);
            if (result && archived) this.scheduler.pause(id);
            return result;
          }, { behavior: 'immediate' });
          const row = changed ?? this.store.getMissionRow(id);
          if (!row) {
            return c.json({ error: { kind: 'not_found', message: `Mission "${id}" not found` } }, 404);
          }
          if (changed) {
            if (archived) {
              for (const [address, { target }] of this.startupProbes) {
                if (target.kind === 'node' && target.missionId === id) this.cancelStartupTrustProbe(address);
              }
            }
            const event = { type: archived ? 'mission.archived' : 'mission.restored', missionId: id };
            this.papers.invalidate(id);
            this.broadcastMissionEvent(id, event);
            this.broadcastSystemEvent(event);
          }
          return c.json({ id, archivedAt: row.archivedAt });
        });
      }

      // Stale workbench tabs must restore a Mission before editing or deleting it.
      app.use(`${prefix}/missions/:id/*`, async (c, next) => {
        const id = c.req.param('id');
        if (this.store.getMissionRow(id)?.archivedAt != null) {
          return c.json({
            error: { kind: 'mission_archived', message: `Restore archived Mission "${id}" first` },
          }, 409);
        }
        await next();
      });

      app.get(`${prefix}/git/sync-status`, async (c) => {
        const missionFilter = c.req.query('mission')?.trim() || undefined;
        const forceFetch = c.req.query('fetch') === '1' || c.req.query('fetch') === 'true';
        const result = await this.collectGitSyncStatus({
          missionId: missionFilter,
          forceFetch,
        });
        return c.json(result);
      });

      app.post(`${prefix}/missions`, async (c) => {
        const body = (await c.req.json()) as {
          yaml?: string;
          mission?: MissionFile;
          agentsMd?: string;
          overleaf?: unknown;
        };
        try {
          const parsed = body.yaml
            ? parseMissionYaml(body.yaml)
            : MissionFileSchema.parse(body.mission ?? body);
          if (parsed.mission.overleaf) {
            throw new Error('Supply Overleaf configuration separately from the Mission file.');
          }
          if (body.overleaf != null && isSuperAgentRequest(c)) {
            return c.json({ error: { kind: 'forbidden', message: 'Operator access required' } }, 403);
          }
          const existing = this.store.getMissionRow(parsed.mission.id);
          if (existing) {
            if (existing.archivedAt != null) {
              return c.json(
                {
                  error: {
                    kind: 'mission_archived',
                    message: `Mission "${parsed.mission.id}" is archived. Restore it before reusing this ID.`,
                  },
                },
                409,
              );
            }
            return c.json(
              {
                error: {
                  kind: 'conflict',
                  message: `Mission "${parsed.mission.id}" already exists`,
                },
              },
              409,
            );
          }
          const id = parsed.mission.id;
          let different: string[] | undefined;
          if (body.overleaf != null) {
            different = await this.overleafBindings.create(
              parsed, body.overleaf, c.req.raw.signal, body.yaml, body.agentsMd,
            );
          } else {
            this.store.createMission(parsed, { rawYaml: body.yaml, agentsMd: body.agentsMd });
          }
          if (!this.store.getMissionRow(id)) throw new BindingConflict('Mission removed during binding.');
          this.kanban.ensureKanbanLayout(id);
          if (this.enableBackgroundLoops) this.startKanbanWatchers();
          this.store.appendEvent({
            missionId: id,
            actorNode: 'operator:web',
            kind: 'mission.created',
            payload: {
              name: parsed.mission.name,
              template: parsed.mission.template,
              nodeCount: this.store.listNodeRows(id).length,
            },
          });
          this.broadcastSystemEvent({
            type: 'mission.changed',
            missionId: id,
          });
          const snap = this.buildMissionSnapshot(id);
          return c.json(different?.length ? { ...snap, overleafDifferences: different } : snap, 201);
        } catch (err) {
          if (err instanceof BindingConflict) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.get(`${prefix}/missions/:id`, async (c) => {
        const id = c.req.param('id');
        const liveTerms = await this.listMissionTerminals(id).catch(() => null);
        const snap = this.buildMissionSnapshot(id, liveTerms ?? [], {
          liveQueried: liveTerms !== null,
        });
        if (!snap) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const machines = await this.hc.machineList().catch(() => []);
        return this.jsonResponseWithCompression(c.req.header('accept-encoding'), { ...snap, machines });
      });

      app.patch(`${prefix}/missions/:id`, async (c) => {
        const id = c.req.param('id');
        const row = this.store.getMissionRow(id);
        if (!row) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const body = (await c.req.json()) as {
          name?: string;
          template?: MissionTemplate;
          overleaf?: unknown;
          status?: string;
          background?: string;
          knowledge?: KnowledgeRef[];
          scheduler?: Partial<MissionSchedulerConfig>;
          recovery?: Partial<MissionRecoveryConfig>;
          notify_nodes?: boolean;
          dispatcher_client?: HarnessClient;
          dispatcher_model?: string;
          dispatcher_effort?: EffortLevel;
        };
        try {
          let validatedTemplate: MissionTemplate | undefined;
          if (body.template !== undefined) {
            const parsedTemplate = MissionTemplateSchema.safeParse(body.template);
            if (!parsedTemplate.success) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Invalid mission template "${String(body.template)}"; expected "general" or "research"`,
                  },
                },
                400,
              );
            }
            validatedTemplate = parsedTemplate.data;
          }
          if (body.overleaf !== undefined && isSuperAgentRequest(c)) {
            return c.json({ error: { kind: 'forbidden', message: 'Operator access required' } }, 403);
          }
          const patch = {
            name: body.name,
            template: validatedTemplate,
            status: body.status,
            background: body.background,
            knowledge: body.knowledge,
            scheduler: body.scheduler,
            recovery: body.recovery,
          };
          let different: string[] | undefined;
          if (body.overleaf != null) {
            different = await this.overleafBindings.edit(id, patch, body.overleaf, c.req.raw.signal);
          } else {
            this.store.updateMissionMeta(id, { ...patch, overleaf: body.overleaf }, 'user:web');
          }
          if (
            body.notify_nodes &&
            (body.background !== undefined || body.knowledge !== undefined)
          ) {
            for (const node of this.store.listNodeRows(id)) {
              const hasStartedConversation = node.lastTurn > 0 || node.hcStatus === 'working';
              const isLiveSynced =
                Boolean(node.hcAddress) &&
                node.reconcileState !== 'stopped' &&
                node.reconcileState !== 'machine_offline';
              if (node.client && isLiveSynced && hasStartedConversation) {
                this.delivery.enqueueMessage({
                  missionId: id,
                  fromNode: 'system:rules',
                  toNode: node.id,
                  relation: 'system',
                  kind: 'notice',
                  expectsReply: false,
                  content:
                    'Mission background or knowledge references have been updated. Run `muho context` to refresh.',
                });
              }
            }
          }
          if (body.scheduler?.enabled) {
            await this.ensureDispatcherNode(id, {
              client: body.dispatcher_client,
              model: body.dispatcher_model,
              effort: body.dispatcher_effort,
            });
            this.scheduler.evaluateAndWakeDispatcher(id, 'scheduler_enabled');
          } else if (
            body.scheduler?.enabled === false ||
            (body.status && body.status !== 'active')
          ) {
            // Immediately cancel any undelivered `system:scheduler` wakeups when paused/disabled
            this.scheduler.pause(id);
          }
          const liveTerms = await this.listMissionTerminals(id).catch(() => []);
          const snap = this.buildMissionSnapshot(id, liveTerms);
          this.broadcastMissionEvent(id, { type: 'mission.updated', mission: snap?.mission });
          return c.json(different?.length ? { ...snap, overleafDifferences: different } : snap);
        } catch (err) {
          if (err instanceof BindingConflict) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.delete(`${prefix}/missions/:id`, async (c) => {
        const id = c.req.param('id');
        const row = this.store.getMissionRow(id);
        if (!row) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const killTerminals = c.req.query('kill_terminals') !== 'false';
        const killAdopted = c.req.query('kill_adopted') === 'true';
        const archiveSessions = c.req.query('archive_sessions') !== 'false';
        const purgeFiles = c.req.query('purge_files') === 'true';

        // Track adopted terminals BEFORE removing node rows so mission deletion detaches
        // pre-existing user terminals by default instead of killing them.
        const adoptedAddrs = new Set<string>();
        const adoptedNodeIds = new Set<string>();
        for (const n of this.store.listNodeRows(id)) {
          if (n.ownership === 'adopted') {
            adoptedNodeIds.add(n.id);
            if (n.hcAddress) adoptedAddrs.add(n.hcAddress);
          }
        }

        // Collect all git-worktree targets BEFORE archiving/removing nodes so `purge_files=true`
        // cannot miss `.muho-worktrees/<missionId>` (ADR-0007 D8 + ADR-0008).
        const worktreeTargets = new Set<string>();
        if (purgeFiles) {
          for (const n of this.store.listNodeRows(id)) {
            if (n.isolation === 'git-worktree' && n.workspacePath) {
              worktreeTargets.add(`${n.hcMachine}::${n.workspacePath}`);
            }
          }
          for (const arc of this.archives.listArchives({ missionId: id })) {
            if (arc.isolation === 'git-worktree' && arc.workspace_path) {
              worktreeTargets.add(`${arc.machine}::${arc.workspace_path}`);
            }
          }
        }

        // ADR-0007 D8 + ADR-0008: archive active Agent sessions into durable global storage before deletion,
        // and ALWAYS migrate pre-existing Mission archives to `$MUHO_HOME/archives/` with `origin_mission_deleted=true`.
        const archivedBeforeDelete = archiveSessions
          ? await this.archives.archiveMissionNodesBeforeDelete(id, {
              keepTerminals: !killTerminals,
              killAdopted,
              dropWorktree: purgeFiles,
            })
          : [];
        this.archives.migrateMissionArchivesBeforeDelete(id, {
          worktreesPurged: purgeFiles,
        });

        const liveTerms = await this.hc
          .terminalList({ all: true, labels: { 'muho.mission': id } })
          .catch(() => []);
        const killedTerminals: string[] = [];
        const detachedTerminals: string[] = [];

        for (const t of liveTerms) {
          this.cancelStartupTrustProbe(t.address);
          this.terminalAddrToNode.delete(t.address);
          if (t.state !== 'live') continue;
          const isAdopted =
            t.labels['muho.ownership'] === 'adopted' ||
            adoptedAddrs.has(t.address) ||
            (t.labels['muho.node'] ? adoptedNodeIds.has(t.labels['muho.node']) : false);
          const shouldKill = isAdopted ? killAdopted : killTerminals;
          if (shouldKill) {
            await this.killAndCleanManagedTerminal(t.address);
            if (this.syncHerdrApp && !isAdopted) {
              const machine = t.address.includes('/')
                ? t.address.slice(0, t.address.indexOf('/'))
                : 'local';
              await this.herdrSync
                .removeTerminalFromHerdrSpace({ machine, address: t.address })
                .catch(() => {});
            }
            killedTerminals.push(t.address);
          } else {
            // Strip Muho managed labels so surviving terminals are cleanly unmanaged (ADR-0007 D8)
            await stripMuhoLabels(this.hc, t.address).catch(() => {});
            detachedTerminals.push(t.address);
          }
        }

        // If purging, clean up only Muho-managed `.muho-worktrees/<missionId>` (NEVER main repos)
        if (purgeFiles) {
          for (const key of worktreeTargets) {
            const [machine, repoPath] = key.split('::');
            const on = machine && machine !== 'local' ? machine : undefined;
            const wtMissionDir = join(repoPath, '.muho-worktrees', id);
            await this.hc
              .machineExec({
                on,
                cwd: repoPath,
                argv: ['rm', '-rf', wtMissionDir],
              })
              .catch(() => {});
            await this.hc
              .machineExec({
                on,
                cwd: repoPath,
                argv: ['git', 'worktree', 'prune'],
              })
              .catch(() => {});
          }
        }

        const watcherCleanup = this.kanbanWatchers.get(id);
        if (watcherCleanup) {
          watcherCleanup();
          this.kanbanWatchers.delete(id);
        }

        const result = this.store.deleteMission(id, { purgeFiles });
        this.cleanupNodeEnvFile(id);
        this.broadcastMissionEvent(id, { type: 'mission.deleted', missionId: id });
        return c.json({
          ok: result.deleted,
          deleted: id,
          archivedSessions: archivedBeforeDelete.map((a) => a.archive_id),
          killedTerminals,
          detachedTerminals,
          trashPath: result.trashPath,
          purged: purgeFiles,
        });
      });

      // Global Settings: Model Catalog (`$MUHO_HOME/models.yaml`, ADR-0007 D2)
      app.get(`${prefix}/models`, (c) => {
        return c.json(this.modelCatalog.readCatalog());
      });

      app.put(`${prefix}/models`, async (c) => {
        const body = (await c.req.json()) as { models?: GlobalModelProfile[] };
        try {
          const catalog = this.modelCatalog.replaceModels(body.models ?? []);
          return c.json(catalog);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.post(`${prefix}/models`, async (c) => {
        const body = (await c.req.json()) as GlobalModelProfile;
        try {
          const catalog = this.modelCatalog.upsertModel(body);
          return c.json(catalog, 201);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.delete(`${prefix}/models/:modelId`, (c) => {
        const modelId = c.req.param('modelId');
        const res = this.modelCatalog.deleteModel(modelId);
        if (!res.deleted) {
          return c.json(
            { error: { kind: 'not_found', message: `Model profile "${modelId}" not found` } },
            404,
          );
        }
        return c.json({ ok: true, deleted: modelId, catalog: res.catalog });
      });

      // Global Settings: Default Dispatcher Harness / Model / Effort
      app.get(`${prefix}/dispatch/defaults`, (c) => {
        return c.json({ defaults: this.modelCatalog.getDispatcherDefaults() });
      });

      app.put(`${prefix}/dispatch/defaults`, async (c) => {
        const body = (await c.req.json()) as {
          client?: HarnessClient;
          model?: string;
          effort?: EffortLevel;
        };
        try {
          const catalog = this.modelCatalog.setDispatcherDefaults(body);
          return c.json({
            defaults: catalog.dispatcher_defaults ?? { client: 'codex' },
            catalog,
          });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      // Global Settings: Global AGENTS.md, Global SKILL.md & Harnesses probe (ADR-0007 D7)
      app.get(`${prefix}/global/agents-md`, (c) => {
        return c.json({
          path: this.store.globalAgentsMdPath(),
          content: this.store.readGlobalAgentsMd(),
        });
      });

      app.put(`${prefix}/global/agents-md`, async (c) => {
        const body = (await c.req.json()) as { content?: string };
        const hash = this.store.writeGlobalAgentsMd(body.content ?? '');
        return c.json({ ok: true, sha256: hash });
      });

      app.get(`${prefix}/global/skill`, (c) => {
        return c.json({
          path: this.store.globalSkillMdPath(),
          content: this.store.readGlobalSkillMd(),
        });
      });

      app.put(`${prefix}/global/skill`, async (c) => {
        const body = (await c.req.json()) as { content?: string };
        const hash = this.store.writeGlobalSkillMd(body.content ?? '');
        this.skillRegistry.ensureBuiltinSkill();
        await this.skillSync.syncAllOnlineMachines({ skillIds: ['muho'] });
        return c.json({ ok: true, sha256: hash });
      });

      // ADR-0009 + ADR-0010: Top-level Device / Machine domain endpoints (Operator-only)
      app.get(`${prefix}/machines`, async (c) => {
        const refresh = c.req.query('refresh') === 'true' || c.req.query('refresh') === '1';
        const machines = await this.machines.listMachines({ refresh });
        return c.json({
          machines,
          server_identity: this.identity,
          server_machine_id: this.identity.machine_id,
          server_display_name: this.identity.display_name,
        });
      });

      app.get(`${prefix}/machines/ssh-hosts`, async (c) => {
        const hosts = await this.machines.listSshHostSuggestions();
        return c.json({ hosts });
      });

      const respondMachineError = (c: Context, err: unknown) => {
        if (err instanceof MachineOperationError) {
          return c.json(
            {
              error: {
                kind: err.kind,
                message: err.message,
                ...(err.details ? { details: err.details } : {}),
              },
            },
            err.status as 400 | 404 | 409 | 501 | 502,
          );
        }
        if (err instanceof HcRpcError) {
          const status =
            err.kind === 'not_found' || err.kind === 'machine_unknown'
              ? 404
              : err.kind === 'already_exists'
                ? 409
                : err.kind === 'invalid_argument' || err.kind === 'usage'
                  ? 400
                  : err.kind === 'unavailable'
                    ? 503
                    : 502;
          return c.json(
            {
              error: {
                kind: err.kind ?? 'hc_error',
                message: err.message,
              },
            },
            status,
          );
        }
        return c.json(
          { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
          500,
        );
      };

      app.post(`${prefix}/machines`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          target?: string;
          via?: string;
          name?: string;
          session?: string;
          temporary?: boolean;
          install?: boolean;
          sync_skills?: boolean;
        };
        try {
          const result = await this.machines.addMachine(body);
          return c.json({ ok: true, ...result }, 201);
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.get(`${prefix}/machines/:name/telemetry`, async (c) => {
        const name = c.req.param('name');
        const refresh = c.req.query('refresh') === 'true' || c.req.query('refresh') === '1';
        const limitRaw = c.req.query('limit');
        const processLimit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
        try {
          const telemetry = await this.machines.getMachineTelemetry(name, {
            refresh,
            ...(processLimit && Number.isFinite(processLimit) ? { processLimit } : {}),
          });
          return c.json({ telemetry });
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.post(`${prefix}/machines/:name/disable`, async (c) => {
        const name = c.req.param('name');
        try {
          await this.machines.disableMachine(name);
          return c.json({ ok: true });
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.post(`${prefix}/machines/:name/enable`, async (c) => {
        const name = c.req.param('name');
        try {
          const machine = await this.machines.enableMachine(name);
          if (machine.state === 'connected') await this.restoreMachineTransports(name);
          else this.pendingMachineEnables.add(name);
          return c.json({ ok: true, machine });
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.post(`${prefix}/machines/:name/connect`, async (c) => {
        const name = c.req.param('name');
        try {
          const result = await this.machines.connectMachine(name);
          return c.json({ ok: true, ...result });
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.patch(`${prefix}/machines/:name`, async (c) => {
        const name = c.req.param('name');
        const body = (await c.req.json().catch(() => ({}))) as {
          new_name?: string;
          update_references?: boolean;
        };
        try {
          const result = await this.machines.renameMachine(name, body.new_name ?? '', {
            updateReferences: body.update_references !== false,
          });
          return c.json({ ok: true, ...result });
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.post(`${prefix}/machines/:name/update-hc`, async (c) => {
        const name = c.req.param('name');
        try {
          const result = await this.machines.updateMachineHc(name);
          return c.json(result);
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.delete(`${prefix}/machines/:name`, async (c) => {
        const name = c.req.param('name');
        const force = c.req.query('force') === 'true' || c.req.query('force') === '1';
        try {
          const result = await this.machines.removeMachine(name, { force });
          return c.json({ ok: true, ...result });
        } catch (err) {
          return respondMachineError(c, err);
        }
      });

      app.post(`${prefix}/machines/:name/sync-skills`, async (c) => {
        const name = c.req.param('name');
        const body = (await c.req.json().catch(() => ({}))) as {
          force?: boolean;
          skill_ids?: string[];
        };
        try {
          this.machines.requireEnabled(name);
          const result = await this.skillSync.syncMachine(name, {
            force: Boolean(body.force),
            ...(Array.isArray(body.skill_ids) && body.skill_ids.length > 0
              ? { skillIds: body.skill_ids }
              : {}),
          });
          if (!result.online) {
            return c.json(
              {
                error: {
                  kind: 'machine_offline',
                  message: result.error ?? `Machine "${name}" is offline`,
                },
                result,
              },
              503,
            );
          }
          return c.json({ ok: true, result });
        } catch (err) {
          if (err instanceof MachineOperationError) return respondMachineError(c, err);
          if (
            err instanceof HcRpcError &&
            (err.kind === 'unavailable' || err.kind === 'machine_unknown')
          ) {
            return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
          }
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            500,
          );
        }
      });

      // ADR-0009: Global curated Skill library & two-stage cross-machine sync (Operator-only)
      app.get(`${prefix}/skills`, async (c) => {
        const refresh = c.req.query('refresh') === 'true' || c.req.query('refresh') === '1';
        const [skills, machines] = await Promise.all([
          Promise.resolve(this.skillRegistry.listSkills()),
          this.machines.listMachines({ refresh }),
        ]);
        return c.json({ skills, machines });
      });

      app.get(`${prefix}/skills/local-candidates`, (c) => {
        const extraDir = c.req.query('dir');
        const candidates = this.skillRegistry.scanLocalCandidates({
          ...(this.localHomeDir ? { homeDir: this.localHomeDir } : {}),
          ...(extraDir ? { extraDirs: [extraDir] } : {}),
        });
        return c.json({ candidates });
      });

      app.post(`${prefix}/skills/inspect-git`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          repo_url?: string;
          ref?: string;
        };
        if (!body.repo_url?.trim()) {
          return c.json(
            { error: { kind: 'invalid_argument', message: 'repo_url is required' } },
            400,
          );
        }
        try {
          const result = this.skillRegistry.inspectGitRepo(body.repo_url, body.ref);
          return c.json(result);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'git_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.post(`${prefix}/skills/import`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          source_type?: 'git' | 'local_copy' | 'manual';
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
        };

        try {
          const imported: Array<ReturnType<SkillRegistry['getSkill']>> = [];
          if (body.source_type === 'git') {
            if (!body.repo_url?.trim()) {
              return c.json(
                { error: { kind: 'invalid_argument', message: 'repo_url is required' } },
                400,
              );
            }
            const subpaths =
              Array.isArray(body.subpaths) && body.subpaths.length > 0
                ? body.subpaths
                : [body.subpath];
            for (const sp of subpaths) {
              const sk = this.skillRegistry.importFromGit({
                repoUrl: body.repo_url,
                subpath: sp,
                ref: body.ref,
                id: subpaths.length === 1 ? body.id : undefined,
                overwrite: Boolean(body.overwrite),
              });
              imported.push(sk);
            }
          } else if (body.source_type === 'local_copy') {
            const paths =
              Array.isArray(body.source_paths) && body.source_paths.length > 0
                ? body.source_paths
                : body.source_path
                  ? [body.source_path]
                  : [];
            if (paths.length === 0) {
              return c.json(
                { error: { kind: 'invalid_argument', message: 'source_path is required' } },
                400,
              );
            }
            for (const p of paths) {
              const sk = this.skillRegistry.importFromLocalCopy({
                sourcePath: p,
                id: paths.length === 1 ? body.id : undefined,
                overwrite: Boolean(body.overwrite),
              });
              imported.push(sk);
            }
          } else if (body.source_type === 'manual') {
            if (!body.id?.trim() || typeof body.content !== 'string') {
              return c.json(
                {
                  error: {
                    kind: 'invalid_argument',
                    message: 'id and content are required for manual skill',
                  },
                },
                400,
              );
            }
            imported.push(
              this.skillRegistry.createManualSkill({
                id: body.id,
                name: body.name,
                description: body.description,
                content: body.content,
              }),
            );
          } else {
            return c.json(
              {
                error: {
                  kind: 'invalid_argument',
                  message: 'source_type must be "git", "local_copy", or "manual"',
                },
              },
              400,
            );
          }

          const shouldSync = body.sync !== false;
          const syncResults = shouldSync
            ? await this.skillSync.syncAllOnlineMachines({
                skillIds: imported.filter(Boolean).map((s) => s!.id),
              })
            : null;

          return c.json(
            {
              ok: true,
              skill: imported[0] ?? null,
              skills: imported.filter(Boolean),
              sync: syncResults,
            },
            201,
          );
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_argument',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.post(`${prefix}/skills/sync`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          machine?: string;
          skill_id?: string;
          force?: boolean;
        };
        try {
          if (body.machine?.trim()) {
            const res = await this.skillSync.syncMachine(body.machine.trim(), {
              ...(body.skill_id ? { skillIds: [body.skill_id] } : {}),
              force: Boolean(body.force),
            });
            if (!res.online) {
              return c.json(
                {
                  error: {
                    kind: 'machine_offline',
                    message: res.error ?? `Machine "${body.machine}" is offline`,
                  },
                  results: { [body.machine.trim()]: res },
                },
                503,
              );
            }
            return c.json({ ok: true, results: { [body.machine.trim()]: res } });
          }

          const results = await this.skillSync.syncAllOnlineMachines({
            ...(body.skill_id ? { skillIds: [body.skill_id] } : {}),
            force: Boolean(body.force),
          });
          return c.json({ ok: true, results });
        } catch (err) {
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            500,
          );
        }
      });

      app.get(`${prefix}/skills/:id`, async (c) => {
        const id = c.req.param('id');
        try {
          const skill = this.skillRegistry.getSkill(id);
          if (!skill) {
            return c.json(
              { error: { kind: 'not_found', message: `Skill "${id}" not found` } },
              404,
            );
          }
          const content = this.skillRegistry.readSkillMd(id);
          const files = this.skillRegistry.listSkillFiles(id);
          const machines = await this.machines.listMachines({ refresh: false });
          const machineStates = machines.map((m) => ({
            machine: m.name,
            is_hub: m.is_hub,
            machine_state: m.state,
            state: m.skill_states.find((st) => st.skill_id === id) ?? {
              machine: m.name,
              skill_id: id,
              status: m.state === 'connected' ? 'missing' : 'offline',
              remote_tree_hash: null,
              expected_tree_hash: skill.tree_hash,
              harnesses: [],
              synced_at: null,
            },
          }));
          return c.json({ skill, content, files, machine_states: machineStates });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_argument',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.patch(`${prefix}/skills/:id`, async (c) => {
        const id = c.req.param('id');
        const body = (await c.req.json().catch(() => ({}))) as {
          enabled?: boolean;
          target_machines?: 'all' | string[];
          content?: string;
          name?: string;
          description?: string;
          sync?: boolean;
        };
        try {
          const updated = this.skillRegistry.updateSkill(id, {
            enabled: body.enabled,
            target_machines: body.target_machines,
            content: body.content,
            name: body.name,
            description: body.description,
          });
          const syncResults =
            body.sync !== false
              ? await this.skillSync.syncAllOnlineMachines({
                  ...(updated.enabled
                    ? { skillIds: [updated.id] }
                    : { removeSkillIds: [updated.id] }),
                })
              : null;
          return c.json({ ok: true, skill: updated, sync: syncResults });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes('not found') ? 404 : 400;
          return c.json(
            { error: { kind: status === 404 ? 'not_found' : 'invalid_argument', message: msg } },
            status,
          );
        }
      });

      app.post(`${prefix}/skills/:id/update`, async (c) => {
        const id = c.req.param('id');
        const body = (await c.req.json().catch(() => ({}))) as { sync?: boolean };
        try {
          const updated = this.skillRegistry.updateGitSkill(id);
          const syncResults =
            body.sync !== false
              ? await this.skillSync.syncAllOnlineMachines({ skillIds: [updated.id] })
              : null;
          return c.json({ ok: true, skill: updated, sync: syncResults });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes('not found') ? 404 : 400;
          return c.json(
            { error: { kind: status === 404 ? 'not_found' : 'git_error', message: msg } },
            status,
          );
        }
      });

      app.delete(`${prefix}/skills/:id`, async (c) => {
        const id = c.req.param('id');
        const skipSync = c.req.query('sync') === 'false' || c.req.query('sync') === '0';
        try {
          const removed = this.skillRegistry.deleteSkill(id);
          const syncResults = !skipSync
            ? await this.skillSync.syncAllOnlineMachines({ removeSkillIds: [removed.id] })
            : null;
          return c.json({ ok: true, deleted: removed, sync: syncResults });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes('not found') ? 404 : 400;
          return c.json(
            { error: { kind: status === 404 ? 'not_found' : 'invalid_argument', message: msg } },
            status,
          );
        }
      });

      app.get(`${prefix}/harnesses`, async (c) => {
        const machines = await this.hc.machineList().catch(() => []);
        return c.json({
          harnesses: listHarnessMetadata(),
          machines,
          muhoHome: this.muhoHome,
        });
      });

      // Sync active UI terminal palette so hc-core answers OSC 10/11 color queries consistently
      app.put(`${prefix}/display`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as HcDisplayFacts;
        const nextCell = normalizeDisplayCell(body.cell);
        const next: HcDisplayFacts = {
          fg:
            typeof body.fg === 'string' && body.fg.trim()
              ? body.fg.trim()
              : this.activeDisplayFacts.fg,
          bg:
            typeof body.bg === 'string' && body.bg.trim()
              ? body.bg.trim()
              : this.activeDisplayFacts.bg,
          cursor:
            typeof body.cursor === 'string' && body.cursor.trim()
              ? body.cursor.trim()
              : this.activeDisplayFacts.cursor,
          ...(nextCell || this.activeDisplayFacts.cell
            ? { cell: nextCell ?? this.activeDisplayFacts.cell }
            : {}),
        };
        this.activeDisplayFacts = next;
        for (const ws of this.terminalControllers.values()) {
          if (ws.data.kind === 'node_terminal' || ws.data.kind === 'operator_terminal') {
            ws.data.display = next;
            ws.data.attachStream?.facts(next);
          }
        }
        return c.json({ ok: true, display: next });
      });

      // Global Operator Defaults (`$MUHO_HOME/models.yaml` -> `operator_defaults`)
      app.get(`${prefix}/operators/defaults`, (c) => {
        return c.json({
          defaults: this.modelCatalog.getOperatorDefaults(),
          muhoHome: this.muhoHome,
        });
      });

      app.put(`${prefix}/operators/defaults`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          client?: HarnessClient | 'terminal';
          model?: string;
          effort?: EffortLevel;
          cwd?: string;
        };
        try {
          const catalog = this.modelCatalog.setOperatorDefaults(body);
          return c.json({
            defaults: catalog.operator_defaults ?? this.modelCatalog.getOperatorDefaults(),
            muhoHome: this.muhoHome,
          });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      // ADR-0011: Global SuperAgent Router endpoints (`/api/ui/superagent/*`)
      const isSuperAgentRequest = (c: Context): boolean => {
        const detail = c.get('operatorAuth' as never) as OperatorAuthDetail | undefined;
        return detail?.role === 'superagent';
      };
      app.get(`${prefix}/superagent/tasks`, (c) => c.json(this.tasks.list()));
      app.post(`${prefix}/superagent/tasks/:action`, async (c) => {
        try {
          const action = c.req.param('action');
          if (action !== 'cancel' && !isSuperAgentRequest(c))
            throw new GateError('仅 Router 可处理委托', 403);
          return c.json(await this.tasks.action(action, await c.req.json()));
        } catch (error) {
          return gateError(c, error);
        }
      });

      app.get(`${prefix}/superagent/config`, (c) => {
        return c.json({
          config: this.superagent.getConfig(),
          muhoHome: this.muhoHome,
        });
      });

      app.put(`${prefix}/superagent/config`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          client?: HarnessClient;
          model?: string | null;
          effort?: EffortLevel | null;
          auto_rotate_turns?: number;
          proactive_callbacks?: boolean;
          restart?: boolean;
        };
        try {
          const updated = await this.superagent.updateConfig({
            ...(body.client !== undefined ? { client: body.client } : {}),
            ...(body.model !== undefined ? { model: body.model ?? '' } : {}),
            ...(body.effort !== undefined ? { effort: (body.effort ?? '') as EffortLevel } : {}),
            ...(typeof body.auto_rotate_turns === 'number'
              ? { auto_rotate_turns: body.auto_rotate_turns }
              : {}),
            ...(typeof body.proactive_callbacks === 'boolean'
              ? { proactive_callbacks: body.proactive_callbacks }
              : {}),
            ...(typeof body.restart === 'boolean' ? { restart: body.restart } : {}),
          });
          return c.json(updated);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.get(`${prefix}/superagent/openviking`, (c) => {
        if (isSuperAgentRequest(c)) return gateError(c, new GateError('仅用户可查看记忆设置', 403));
        return c.json(this.memory.status());
      });
      app.post(`${prefix}/superagent/openviking/tools`, async (c) => {
        if (isSuperAgentRequest(c)) return gateError(c, new GateError('仅用户可管理记忆插件', 403));
        try {
          return c.json(await memoryTools.run(await c.req.json()));
        } catch (error) {
          const message = error instanceof MemoryError ? error.message : '执行机操作失败，请检查连接';
          return c.json({ error: { kind: 'memory_tools', message } }, 400);
        }
      });
      app.get(`${prefix}/superagent/openviking/locations`, (c) => {
        if (isSuperAgentRequest(c)) return gateError(c, new GateError('仅用户可查看记忆目录', 403));
        return c.json(this.memory.locations());
      });
      app.post(`${prefix}/superagent/openviking/test`, async (c) => {
        if (isSuperAgentRequest(c))
          return gateError(c, new GateError('仅用户可测试记忆服务', 403));
        try {
          return c.json({ version: await this.memory.test(await c.req.json()) });
        } catch (error) {
          const message = error instanceof MemoryError ? error.message : '连接失败，请检查地址和服务状态';
          return c.json({ error: { kind: 'invalid_params', message } }, 400);
        }
      });
      app.put(`${prefix}/superagent/openviking`, async (c) => {
        if (isSuperAgentRequest(c))
          return gateError(c, new GateError('仅用户可修改记忆服务', 403));
        try {
          return c.json(this.memory.save(await c.req.json()));
        } catch (error) {
          const message = error instanceof MemoryError ? error.message : '保存失败，请检查 Server 配置';
          return c.json({ error: { kind: 'invalid_params', message } }, 400);
        }
      });

      app.get(`${prefix}/superagent/state`, async (c) => {
        const state = await this.superagent.getRuntimeState(
          this.recentOperatorLaunchAt.get(SUPERAGENT_OPERATOR_ID),
        );
        const attention = this.subs.listAllAttention({ includeResolved: false });
        return c.json({
          state,
          config: this.superagent.getConfig(),
          attentionCount: attention.length,
          feishu: this.feishu.status(),
          muhoHome: this.muhoHome,
        });
      });

      app.get(`${prefix}/superagent/entries`, (c) => {
        const includeFolded = c.req.query('include_folded') !== 'false';
        const rawLimit = Number.parseInt(c.req.query('limit') ?? '150', 10);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 150;
        return c.json({
          entries: this.superagent.listEntries({ includeFolded, limit }),
        });
      });

      app.get(`${prefix}/superagent/history`, (c) => {
        const search = c.req.query('search')?.trim() || undefined;
        const aroundId = c.req.query('around')?.trim() || undefined;
        const rawRecent = Number.parseInt(c.req.query('recent') ?? '20', 10);
        const recent = Number.isFinite(rawRecent) && rawRecent > 0 ? rawRecent : 20;
        return c.json(this.superagent.queryHistory({ search, aroundId, recent }));
      });

      app.post(`${prefix}/superagent/messages`, async (c) => {
        if (isSuperAgentRequest(c))
          return gateError(c,new GateError('Router 不能代替用户发起委托',403));
        const body = (await c.req.json().catch(() => ({}))) as {
          text?: string;
          focus_mission_id?: string | null;
          focus_node_id?: string | null;
          mentions?: Array<{
            raw: string;
            kind?: 'mission' | 'node';
            mission_id: string;
            node_id?: string | null;
          }>;
          reply_to_id?: string | null;
          idempotency_key?: string;
        };
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) {
          return c.json(
            { error: { kind: 'invalid_params', message: 'text is required' } },
            400,
          );
        }
        try {
          const mentions = SuperAgentMentionSchema.array().safeParse(body.mentions ?? []);
          if (!mentions.success || [body.focus_mission_id, body.focus_node_id, body.reply_to_id]
            .some((id) => id != null && (typeof id !== 'string' || /[\s\]]/.test(id)))) {
            throw new RouterInputError('Invalid focus, mentions or reply_to_id');
          }
          const channel = c.req.header('x-muho-actor') === 'operator:cli' ? 'cli' : 'web';
          const sent = await this.superagent.sendUserMessage({
            text,
            source: channel + ':' + c.get('operatorId' as never),
            idempotencyKey: body.idempotency_key ?? c.req.header('Idempotency-Key'),
            focusMissionId: body.focus_mission_id ?? null,
            focusNodeId: body.focus_node_id ?? null,
            mentions: mentions.data,
            replyToId: body.reply_to_id ?? null,
          });
          return c.json({ ok: true, ...sent }, 201);
        } catch (err) {
          if (err instanceof RouterInputError) {
            return c.json({ error: { kind: err.conflict ? 'conflict' : 'invalid_params', message: err.message } },
              err.conflict ? 409 : 400);
          }
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.post(`${prefix}/superagent/rotate`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { summary?: string };
        try {
          const res = await this.superagent.rotateSession({
            summary: typeof body.summary === 'string' ? body.summary : undefined,
            reason: 'manual',
          });
          return c.json({ ok: true, ...res });
        } catch (err) {
          if (err instanceof RouterInputError) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      const controlBot = async (c: Context, action: 'stop' | 'resume') => {
        const body = await c.req.json().catch(() => null);
        let failure: string | undefined;
        try {
          await this.withBotLifecycle(async () => {
            if (action === 'stop') {
              await this.stopBot(body?.hc_address);
            } else {
              this.superagent.resume(body?.pause_id);
              void this.delivery.sweepAllPending().catch(() => {});
            }
          });
        } catch (error) {
          failure = error instanceof Error && error.message ? error.message : '无法确认 Bot 进程状态';
        }
        const state = await this.superagent.getRuntimeState();
        this.broadcastSuperAgentEvent({ type: 'superagent.state', state });
        if (failure) return c.json({ error: { kind: 'conflict', message: failure } }, 409);
        return c.json({ ok: true, state });
      };
      app.post(`${prefix}/superagent/stop`, (c) => controlBot(c, 'stop'));
      app.post(`${prefix}/superagent/resume`, (c) => controlBot(c, 'resume'));

      app.post(`${prefix}/superagent/restart`, async (c) => {
        if (this.superagent.paused) {
          return c.json({error: {kind: 'conflict', message: '请先恢复 Muho Bot'}}, 409);
        }
        const body = (await c.req.json().catch(() => ({}))) as {
          mission_id?: string;
          fresh?: boolean;
        };
        try {
          const row = this.superagent.ensureOperatorRow();
          await this.launchOperatorTerminal(row, {
            initialMissionId: body.mission_id?.trim() || undefined,
            forceFresh: Boolean(body.fresh),
            resetCircuit: true,
          });
          if (body.fresh) {
            this.superagent.resetTranscriptCursor(null, null);
          }
          const state = await this.superagent.getRuntimeState(
            this.recentOperatorLaunchAt.get(SUPERAGENT_OPERATOR_ID),
          );
          return c.json({ ok: true, state });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.post(`${prefix}/superagent/ensure-alive`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { mission_id?: string };
        try {
          this.superagent.ensureOperatorRow();
          const res = await this.ensureOperatorAlive(SUPERAGENT_OPERATOR_ID, {
            missionId: body.mission_id?.trim() || undefined,
          });
          const state = await this.superagent.getRuntimeState(
            this.recentOperatorLaunchAt.get(SUPERAGENT_OPERATOR_ID),
          );
          return c.json({ ok: res.ok, status: res.status, error: res.error, state });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      // Glossary Defaults (`$MUHO_HOME/models.yaml` -> `glossary_defaults`)
      app.get(`${prefix}/glossary/defaults`, (c) => {
        return c.json({
          defaults: this.modelCatalog.getGlossaryDefaults(),
          muhoHome: this.muhoHome,
        });
      });

      app.put(`${prefix}/glossary/defaults`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Partial<GlossaryDefaults>;
        try {
          const catalog = this.modelCatalog.setGlossaryDefaults(body);
          return c.json({
            defaults: catalog.glossary_defaults ?? this.modelCatalog.getGlossaryDefaults(),
            muhoHome: this.muhoHome,
          });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      // Glossary Basket & Knowledge Base CRUD + Batch Read-Only Explainer
      app.get(`${prefix}/glossary`, (c) => {
        const missionId = c.req.query('mission_id') ?? undefined;
        const scopeRaw = c.req.query('scope');
        const scope =
          scopeRaw === 'mission' || scopeRaw === 'global' || scopeRaw === 'all' ? scopeRaw : 'all';
        const statusRaw = c.req.query('status');
        const status =
          statusRaw === 'basket' ||
          statusRaw === 'done' ||
          statusRaw === 'queued' ||
          statusRaw === 'explaining' ||
          statusRaw === 'error' ||
          statusRaw === 'all'
            ? statusRaw
            : 'all';
        const query = c.req.query('q') ?? undefined;
        const items = this.glossary.listItems({
          missionId: missionId === 'null' ? null : missionId,
          scope,
          status,
          query,
        });
        return c.json({ items, defaults: this.modelCatalog.getGlossaryDefaults() });
      });

      app.post(`${prefix}/glossary`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          term?: string;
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
        };
        if (!body.term?.trim()) {
          return c.json({ error: { kind: 'invalid_params', message: 'term is required' } }, 400);
        }
        try {
          const defaults = this.modelCatalog.getGlossaryDefaults();
          const missionId =
            body.mission_id !== undefined
              ? body.mission_id
              : defaults.default_scope === 'global'
                ? null
                : null;
          const result = this.glossary.enqueueItem({
            term: body.term,
            missionId,
            contextSnippet: body.context_snippet,
            sourceNodeId: body.source_node_id,
            sourceClient: body.source_client,
            sourceWorkspace: body.source_workspace,
            userNote: body.user_note,
            status: body.status,
            summary: body.summary,
            contextMeaning: body.context_meaning,
            example: body.example,
            tags: body.tags,
            aliases: body.aliases,
          });
          return c.json(result, 201);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.patch(`${prefix}/glossary/:itemId`, async (c) => {
        const itemId = c.req.param('itemId');
        const body = (await c.req.json().catch(() => ({}))) as {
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
        };
        try {
          const updated = this.glossary.updateItem(itemId, {
            term: body.term,
            missionId: body.mission_id,
            contextSnippet: body.context_snippet,
            userNote: body.user_note,
            summary: body.summary,
            contextMeaning: body.context_meaning,
            example: body.example,
            tags: body.tags,
            aliases: body.aliases,
            status: body.status,
            userEdited: body.user_edited,
          });
          if (!updated) {
            return c.json(
              { error: { kind: 'not_found', message: `Glossary item not found: ${itemId}` } },
              404,
            );
          }
          return c.json({ item: updated });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.delete(`${prefix}/glossary/:itemId`, (c) => {
        const itemId = c.req.param('itemId');
        const deleted = this.glossary.deleteItem(itemId);
        if (!deleted) {
          return c.json(
            { error: { kind: 'not_found', message: `Glossary item not found: ${itemId}` } },
            404,
          );
        }
        return c.json({ ok: true, id: itemId });
      });

      app.post(`${prefix}/glossary/clear-basket`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { mission_id?: string | null };
        const cleared = this.glossary.clearBasket(body.mission_id ?? null);
        return c.json({ ok: true, cleared });
      });

      app.post(`${prefix}/glossary/explain`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          item_ids?: string[];
          mission_id?: string | null;
          client?: HarnessClient;
          model?: string;
          effort?: EffortLevel;
          custom_instructions?: string;
        };
        if (body.client && !HarnessClientSchema.safeParse(body.client).success) {
          return c.json(
            { error: { kind: 'invalid_params', message: `Unsupported client: ${body.client}` } },
            400,
          );
        }
        try {
          const result = await this.glossary.explainBatch({
            itemIds: body.item_ids,
            missionId: body.mission_id,
            client: body.client,
            model: body.model,
            effort: body.effort,
            customInstructions: body.custom_instructions,
          });
          return c.json(result);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      // Global Operator Sessions (above all Missions, full Operator CLI privileges)
      app.get(`${prefix}/operators`, async (c) => {
        const operators = await this.reconcileOperatorSessions();
        return c.json({
          operators,
          defaults: this.modelCatalog.getOperatorDefaults(),
          muhoHome: this.muhoHome,
        });
      });

      app.post(`${prefix}/operators`, async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          title?: string;
          client?: string;
          model?: string | null;
          effort?: string | null;
          cwd?: string;
          missionId?: string;
        };
        const operatorDefaults = this.modelCatalog.getOperatorDefaults();
        const rawClient = body.client?.trim() || operatorDefaults.client || 'codex';
        let client: HarnessClient | 'terminal';
        if (rawClient === 'terminal' || rawClient === 'none') {
          client = 'terminal';
        } else {
          const parsed = HarnessClientSchema.safeParse(rawClient);
          if (!parsed.success) {
            return c.json(
              { error: { kind: 'invalid_params', message: `Unsupported harness "${rawClient}"` } },
              400,
            );
          }
          client = parsed.data;
        }
        const inheritDefault = client === operatorDefaults.client;
        const model =
          body.model !== undefined
            ? body.model?.trim() || null
            : inheritDefault
              ? (operatorDefaults.model ?? null)
              : null;
        const effort =
          body.effort !== undefined
            ? body.effort?.trim() || null
            : inheritDefault
              ? (operatorDefaults.effort ?? null)
              : null;

        const existing = this.store.listOperatorSessions();
        const seq = existing.length + 1;
        const id = `op-${Date.now().toString(36).slice(-4)}${randomBytes(2).toString('hex')}`;
        const labelMap: Record<HarnessClient | 'terminal', string> = {
          ...(Object.fromEntries(
            HARNESS_CLIENT_IDS.map((cid) => [cid, HARNESS_DESCRIPTORS[cid].operatorLabel]),
          ) as Record<HarnessClient, string>),
          terminal: 'Shell',
        };
        const title = body.title?.trim() || `${labelMap[client]} 总控 #${seq}`;
        const cwd = body.cwd?.trim() || operatorDefaults.cwd || this.muhoHome;
        const now = Date.now();
        const created = this.store.insertOperatorSession({
          id,
          title,
          client,
          model,
          effort,
          cwd,
          hcSpace: '_muho-operator',
          hcTag: id,
          hcAddress: null,
          hcStatus: 'stopped',
          sessionId: null,
          createdAt: now,
          updatedAt: now,
        });
        try {
          const launched = await this.launchOperatorTerminal(created, {
            initialMissionId: body.missionId?.trim() || undefined,
          });
          return c.json({ operator: launched ?? created }, 201);
        } catch (err) {
          return c.json(
            {
              operator: created,
              warning: err instanceof Error ? err.message : String(err),
            },
            201,
          );
        }
      });

      app.patch(`${prefix}/operators/:id`, async (c) => {
        const id = c.req.param('id');
        const existing = this.store.getOperatorSession(id);
        if (!existing) {
          return c.json(
            { error: { kind: 'not_found', message: `Operator "${id}" not found` } },
            404,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as {
          title?: string;
          client?: string;
          model?: string | null;
          effort?: string | null;
          cwd?: string;
          restart?: boolean;
        };
        let nextClient = existing.client;
        if (body.client !== undefined) {
          const rawClient = body.client.trim();
          if (rawClient === 'terminal' || rawClient === 'none') {
            nextClient = 'terminal';
          } else {
            const parsed = HarnessClientSchema.safeParse(rawClient);
            if (!parsed.success) {
              return c.json(
                {
                  error: { kind: 'invalid_params', message: `Unsupported harness "${rawClient}"` },
                },
                400,
              );
            }
            nextClient = parsed.data;
          }
        }
        const nextTitle =
          body.title !== undefined ? body.title.trim() || existing.title : existing.title;
        const nextModel = body.model !== undefined ? body.model?.trim() || null : existing.model;
        const nextEffort =
          body.effort !== undefined ? body.effort?.trim() || null : existing.effort;
        const nextCwd = body.cwd !== undefined ? body.cwd.trim() || this.muhoHome : existing.cwd;
        const runtimeChanged =
          nextClient !== existing.client ||
          nextModel !== existing.model ||
          nextEffort !== existing.effort ||
          nextCwd !== existing.cwd;

        const updated = this.store.updateOperatorSession(id, {
          title: nextTitle,
          client: nextClient,
          model: nextModel,
          effort: nextEffort,
          cwd: nextCwd,
        })!;

        const shouldRestart = body.restart === true || (runtimeChanged && body.restart !== false);
        if (shouldRestart) {
          try {
            const relaunched = await this.launchOperatorTerminal(updated);
            return c.json({ operator: relaunched ?? updated, restarted: true });
          } catch (err) {
            return c.json(
              {
                error: {
                  kind: 'internal_error',
                  message: err instanceof Error ? err.message : String(err),
                },
              },
              500,
            );
          }
        }
        return c.json({ operator: updated, restarted: false });
      });

      app.post(`${prefix}/operators/:id/restart`, async (c) => {
        const id = c.req.param('id');
        const existing = this.store.getOperatorSession(id);
        if (!existing) {
          return c.json(
            { error: { kind: 'not_found', message: `Operator "${id}" not found` } },
            404,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as {
          missionId?: string;
          fresh?: boolean;
        };
        try {
          const launched = await this.launchOperatorTerminal(existing, {
            initialMissionId: body.missionId?.trim() || undefined,
            forceFresh: Boolean(body.fresh),
            resetCircuit: true,
          });
          return c.json({ operator: launched ?? existing });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.post(`${prefix}/operators/:id/ensure-alive`, async (c) => {
        const id = c.req.param('id');
        const existing = this.store.getOperatorSession(id);
        if (!existing) {
          return c.json(
            { error: { kind: 'not_found', message: `Operator "${id}" not found` } },
            404,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as { missionId?: string };
        try {
          const res = await this.ensureOperatorAlive(id, {
            missionId: body.missionId?.trim() || undefined,
          });
          return c.json(res);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'internal_error',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.post(`${prefix}/operators/:id/send`, async (c) => {
        const id = c.req.param('id');
        let existing = this.store.getOperatorSession(id);
        if (!existing) {
          return c.json(
            { error: { kind: 'not_found', message: `Operator "${id}" not found` } },
            404,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as { text?: string };
        const text = body.text ?? '';
        if (!text.trim()) {
          return c.json({ error: { kind: 'invalid_params', message: 'text is required' } }, 400);
        }
        if (existing.client !== 'terminal') {
          const ensured = await this.ensureOperatorAlive(id);
          if (!ensured.ok || !ensured.operator?.hcAddress) {
            return c.json(
              {
                error: {
                  kind: 'unavailable',
                  message: ensured.error ?? `Operator "${id}" is not running`,
                },
              },
              503,
            );
          }
          existing = ensured.operator;
        }
        if (!existing.hcAddress) {
          return c.json(
            { error: { kind: 'not_found', message: `Operator "${id}" has no live terminal` } },
            404,
          );
        }
        await this.hc.terminalSend({
          terminal: existing.hcAddress,
          text,
        });
        return c.json({ ok: true });
      });

      app.delete(`${prefix}/operators/:id`, async (c) => {
        const id = c.req.param('id');
        const existing = this.store.getOperatorSession(id);
        if (!existing) {
          return c.json(
            { error: { kind: 'not_found', message: `Operator "${id}" not found` } },
            404,
          );
        }
        const killTerminal = c.req.query('kill_terminal') !== 'false';
        if (killTerminal && existing.hcAddress) {
          await this.hc.terminalKill(existing.hcAddress).catch(() => {});
          if (this.syncHerdrApp) {
            await this.herdrSync
              .removeTerminalFromHerdrSpace({ machine: 'local', address: existing.hcAddress })
              .catch(() => {});
          }
          this.cancelStartupTrustProbe(existing.hcAddress);
          this.terminalAddrToOperator.delete(existing.hcAddress);
        }
        this.store.deleteOperatorSession(id);
        return c.json({ ok: true, id });
      });

      app.get(`${prefix}/harnesses/models`, async (c) => {
        const rawClient = c.req.query('client');
        const refresh = c.req.query('refresh') === 'true';
        if (rawClient) {
          const parsed = HarnessClientSchema.safeParse(rawClient);
          if (!parsed.success) {
            return c.json(
              { error: { kind: 'invalid_params', message: `Unsupported harness "${rawClient}"` } },
              400,
            );
          }
          const discovery = await discoverHarnessModels(parsed.data, { refresh });
          return c.json(discovery);
        }
        const results = await Promise.all(
          HARNESS_CLIENT_IDS.map((client) => discoverHarnessModels(client, { refresh })),
        );
        return c.json({ harnesses: results });
      });

      // ADR-0008: Pre-check git uncommitted changes for git-worktree nodes before archiving
      app.get(`${prefix}/missions/:id/nodes/:nid/worktree-status`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const nodeRow = this.store.getNodeRow(id, nid);
        if (!nodeRow) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        if (nodeRow.isolation !== 'git-worktree') {
          return c.json({
            isWorktree: false,
            dirty: false,
            changedFilesCount: 0,
            sampleFiles: [],
          });
        }
        const cwd =
          nodeRow.hcMachine === 'local'
            ? this.resolveLocalWorkspacePath(
                nodeRow.effectiveWorkspacePath || nodeRow.workspacePath,
              )
            : nodeRow.effectiveWorkspacePath || nodeRow.workspacePath;
        const on = nodeRow.hcMachine !== 'local' ? nodeRow.hcMachine : undefined;
        try {
          const res = await this.hc.machineExec({
            on,
            cwd,
            argv: ['git', 'status', '--porcelain'],
          });
          const decodedStdout = res.stdout
            ? Buffer.from(res.stdout, 'base64').toString('utf8')
            : '';
          const lines = decodedStdout
            .split('\n')
            .map((l) => l.trimEnd())
            .filter(Boolean);
          return c.json({
            isWorktree: true,
            dirty: lines.length > 0,
            changedFilesCount: lines.length,
            sampleFiles: lines.slice(0, 5),
            effectivePath: cwd,
          });
        } catch {
          return c.json({
            isWorktree: true,
            dirty: false,
            changedFilesCount: 0,
            sampleFiles: [],
            effectivePath: cwd,
          });
        }
      });

      // ADR-0008: Session-Centric Archiving & Cross-Harness Restore endpoints
      app.post(`${prefix}/missions/:id/nodes/:nid/archive`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const body = (await c.req.json().catch(() => ({}))) as {
          title?: string;
          summary?: string;
          tags?: string[];
          drop_worktree?: boolean;
          kanban_card_id?: string | null;
        };
        try {
          const prevNode = this.store.getNodeRow(id, nid);
          const archive = await this.archives.archiveNode({
            missionId: id,
            nodeId: nid,
            title: body.title,
            summary: body.summary,
            tags: body.tags,
            kanbanCardId: body.kanban_card_id,
            dropWorktree: body.drop_worktree,
            actorNode: 'user:web',
          });
          if (prevNode?.hcAddress) {
            this.cancelStartupTrustProbe(prevNode.hcAddress);
            this.terminalAddrToNode.delete(prevNode.hcAddress);
          }
          this.store.rotateNodeTokenGeneration(id, nid);
          this.auth.revokeNodeTokens(id, nid);
          this.subs.autoResolveNodeStateItems({
            missionId: id,
            nodeId: nid,
            reason: 'Auto-resolved: node archived',
            includeNeedHuman: true,
          });
          this.broadcastMissionEvent(id, {
            type: 'node.archived',
            nodeId: nid,
            archiveId: archive.archive_id,
          });
          return c.json({ ok: true, archive }, 201);
        } catch (err) {
          if (err instanceof SessionConflict) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes('not found') ? 404 : 400;
          return c.json(
            { error: { kind: status === 404 ? 'not_found' : 'invalid_params', message: msg } },
            status,
          );
        }
      });

      app.get(`${prefix}/archives`, (c) => {
        const mission = c.req.query('mission') || undefined;
        const q = c.req.query('q') || undefined;
        const client = (c.req.query('client') as HarnessClient | undefined) || undefined;
        const tag = c.req.query('tag') || undefined;
        return c.json({
          archives: this.archives.listArchives({ missionId: mission, q, client, tag }),
        });
      });

      app.get(`${prefix}/archives/:archiveId`, (c) => {
        const archiveId = c.req.param('archiveId');
        const archive = this.archives.getArchive(archiveId);
        if (!archive) {
          return c.json(
            { error: { kind: 'not_found', message: `Archived session "${archiveId}" not found` } },
            404,
          );
        }
        const tail = Number.parseInt(c.req.query('tail') ?? '20', 10) || 20;
        const turns = this.archives.readArchiveTranscript(archiveId, tail);
        return c.json({ archive, turns });
      });

      app.post(`${prefix}/archives/:archiveId/restore`, async (c) => {
        const archiveId = c.req.param('archiveId');
        const body = (await c.req.json().catch(() => ({}))) as {
          mission_id?: string;
          node_id?: string;
          parent?: string | null;
          tag?: string;
          space?: string;
          machine?: string;
          workspace_path?: string;
          client?: HarnessClient;
          model?: string;
          effort?: EffortLevel;
          fallback_bootstrap?: boolean;
        };
        try {
          const plan = this.archives.planRestore(archiveId, {
            targetMissionId: body.mission_id,
            nodeId: body.node_id,
            parent: body.parent,
            tag: body.tag,
            space: body.space,
            machine: body.machine,
            workspacePath: body.workspace_path,
            client: body.client,
            model: body.model,
            effort: body.effort,
            fallbackBootstrap: body.fallback_bootstrap,
            actorNode: 'user:web',
          });

          const targetYaml = this.store.readMissionYaml(plan.targetMissionId);
          if (targetYaml.nodes.length >= this.maxNodesPerMission) {
            return c.json(
              {
                error: {
                  kind: 'rate_limited',
                  message: `Mission "${plan.targetMissionId}" reached max_nodes_per_mission (${this.maxNodesPerMission})`,
                },
              },
              429,
            );
          }
          if (computeTreeDepth(targetYaml.nodes, plan.node.parent) > this.maxTreeDepth) {
            return c.json(
              {
                error: {
                  kind: 'invalid_params',
                  message: `Restoring node "${plan.node.id}" exceeds max_tree_depth (${this.maxTreeDepth})`,
                },
              },
              400,
            );
          }

          this.store.addNodeToMission(plan.targetMissionId, plan.node);
          let launchedArgv: string[] = [];
          let rec: Awaited<ReturnType<typeof reconcileMission>>;
          try {
            const herdrSpaceByName = await this.getHerdrSpaceMap();
            rec = await reconcileMission({
              missionId: plan.targetMissionId,
              desiredNodes: this.store.readMissionYaml(plan.targetMissionId).nodes,
              idleReleased: this.idleReleasedNodes(plan.targetMissionId),
              hc: this.hc,
              effectiveWorkspaces: {
                [plan.node.id]:
                  plan.node.hc.machine === 'local'
                    ? this.resolveLocalWorkspacePath(plan.node.workspace.path)
                    : plan.node.workspace.path,
              },
              herdrSpaceByName,
              herdrSync: this.activeHerdrSync,
              resolveLaunch: async (ctx) => {
                if (
                  ctx.node.id === plan.node.id &&
                  plan.restoreMode === 'native' &&
                  plan.resumeSessionArg
                ) {
                  const spec = await this.buildLaunchForNode({
                    ...ctx,
                    action: 'resume',
                    node: {
                      ...ctx.node,
                      agent: ctx.node.agent
                        ? { ...ctx.node.agent, session_id: plan.resumeSessionArg }
                        : null,
                    },
                  });
                  launchedArgv = unwrapShellWrappedArgv(spec.argv);
                  return spec;
                }
                const spec = await this.buildLaunchForNode(ctx);
                if (ctx.node.id === plan.node.id) {
                  launchedArgv = unwrapShellWrappedArgv(spec.argv);
                }
                return spec;
              },
            });
          } catch (spawnErr) {
            // Roll back mission.yaml & SQLite node entry if reconcile/spawn fails
            this.store.removeNodeFromMission(plan.targetMissionId, plan.node.id);
            throw spawnErr;
          }

          const spawned = rec.applied.find((a) => a.nodeId === plan.node.id);
          if (spawned) {
            const restoredHarnessVersion =
              plan.node.hc.machine === 'local' && plan.node.agent
                ? await this.harnessUpdater
                    .getInstalledVersion(plan.node.agent.client)
                    .catch(() => null)
                : null;
            this.store.patchNodeRuntime(plan.targetMissionId, plan.node.id, {
              address: spawned.hcAddress,
              effectiveWorkspacePath: spawned.effectiveWorkspacePath,
              reconcileState: 'synced',
              ...(restoredHarnessVersion ? { harnessVersion: restoredHarnessVersion } : {}),
            });
            this.terminalAddrToNode.set(spawned.hcAddress, {
              missionId: plan.targetMissionId,
              nodeId: plan.node.id,
            });
            if (plan.node.agent) {
              this.scheduleStartupTrustProbe(
                { kind: 'node', missionId: plan.targetMissionId, nodeId: plan.node.id },
                spawned.hcAddress,
              );
            }
          }

          this.archives.finalizeRestore({
            plan,
            hcAddress: spawned?.hcAddress ?? null,
            actorNode: 'user:web',
          });
          this.broadcastMissionEvent(plan.targetMissionId, {
            type: 'archive.restored',
            archiveId: plan.archive.archive_id,
            nodeId: plan.node.id,
            restoreMode: plan.restoreMode,
          });
          return c.json(
            {
              ok: true,
              node: this.store.getNodeRow(plan.targetMissionId, plan.node.id),
              archive: plan.archive,
              restoreMode: plan.restoreMode,
              fallbackReason: plan.fallbackReason,
              launchedArgv,
            },
            201,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes('not found') ? 404 : 400;
          return c.json(
            { error: { kind: status === 404 ? 'not_found' : 'invalid_params', message: msg } },
            status,
          );
        }
      });

      app.delete(`${prefix}/archives/:archiveId`, (c) => {
        const archiveId = c.req.param('archiveId');
        const deleted = this.archives.deleteArchive(archiveId);
        if (!deleted) {
          return c.json(
            { error: { kind: 'not_found', message: `Archived session "${archiveId}" not found` } },
            404,
          );
        }
        return c.json({ ok: true, deleted: archiveId });
      });

      // Mission Scheduler & Recovery Control Endpoints (ADR-0007 D1/D3/D5)
      app.get(`${prefix}/missions/:id/scheduler/status`, (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        return c.json({
          scheduler: this.scheduler.getStatus(id),
          recovery: this.recovery.getRecoveryConfig(id),
        });
      });

      app.post(`${prefix}/missions/:id/scheduler/tick`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const preStatus = this.scheduler.getStatus(id);
        let dispatcherProvisioned = false;
        if (preStatus.config.enabled && !preStatus.dispatcherExists) {
          const ensured = await this.ensureDispatcherNode(id);
          dispatcherProvisioned = ensured.created || ensured.spawned;
        }
        const res = this.scheduler.evaluateAndWakeDispatcher(id, 'manual_tick', { force: true });
        return c.json({ ...res, dispatcherProvisioned });
      });

      app.post(`${prefix}/missions/:id/recovery/trigger`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const body = (await c.req.json().catch(() => ({}))) as { trigger?: RecoveryTriggerKind };
        const res = this.recovery.triggerRecovery(id, body.trigger ?? 'network.restored');
        this.broadcastMissionEvent(id, { type: 'recovery.triggered', ...res });
        return c.json(res);
      });

      app.post(`${prefix}/missions/:id/reconcile`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const dryRun = c.req.query('dry_run') === 'true';
        const respawnStopped = c.req.query('respawn_stopped') === 'true';
        const missionFile = this.store.readMissionYaml(id);

        const herdrSpaceByName = dryRun ? undefined : await this.getHerdrSpaceMap();
        const recentLaunchForMission = new Map<string, number>();
        for (const node of missionFile.nodes) {
          const ts = this.recentNodeLaunchAt.get(`${id}:${node.id}`);
          if (ts !== undefined) recentLaunchForMission.set(node.id, ts);
        }
        const result = await reconcileMission({
          missionId: id,
          desiredNodes: missionFile.nodes,
          idleReleased: this.idleReleasedNodes(id),
          hc: this.hc,
          dryRun,
          respawnStopped,
          effectiveWorkspaces: this.initialWorkspaces(id),
          herdrSpaceByName,
          herdrSync: dryRun ? undefined : this.activeHerdrSync,
          recentLaunchAtByNode: recentLaunchForMission,
          onBeforeKillTerminal: (addr) => this.markAddressIntentionallyKilled(addr),
          resolveLaunch: (ctx) => this.buildLaunchForNode(ctx),
        });
        if (!dryRun) {
          for (const act of result.applied) {
            if (act.action === 'spawn' || act.action === 'resume') {
              this.recentNodeLaunchAt.set(`${id}:${act.nodeId}`, Date.now());
              this.recoveryCircuitState.delete(`node:${id}:${act.nodeId}`);
              const spawnedNode = result.updatedNodes.find((n) => n.id === act.nodeId);
              if (spawnedNode?.agent && act.hcAddress) {
                this.scheduleStartupTrustProbe(
                  { kind: 'node', missionId: id, nodeId: act.nodeId },
                  act.hcAddress,
                );
              }
            }
          }
        }

        if (!dryRun) {
          const prevReconcileByNode = new Map(
            this.store
              .listNodeRows(id)
              .map((r) => [r.id, { state: r.reconcileState, machine: r.hcMachine }]),
          );
          const reconnectedMachines = new Set<string>();
          for (const entry of result.after) {
            if (entry.state === 'orphaned') continue;
            const prev = prevReconcileByNode.get(entry.nodeId);
            if (prev?.state === 'machine_offline' && entry.state === 'synced') {
              reconnectedMachines.add(prev.machine);
            }
          }
          for (const mName of reconnectedMachines) {
            this.recovery.markMachineReconnected(id, mName);
          }

          for (const entry of result.after) {
            if (entry.state === 'orphaned') continue;
            const updatedNode = result.updatedNodes.find((n) => n.id === entry.nodeId);
            const resolvedAddr = updatedNode?.hc.address ?? entry.hcAddress;
            this.store.patchNodeRuntime(id, entry.nodeId, {
              address: resolvedAddr,
              effectiveWorkspacePath: result.effectiveWorkspaces[entry.nodeId],
              reconcileState: entry.state,
            });
            if (resolvedAddr && (entry.state === 'synced' || entry.state === 'drifted')) {
              this.terminalAddrToNode.set(resolvedAddr, { missionId: id, nodeId: entry.nodeId });
            }
          }

          if (reconnectedMachines.size > 0) {
            this.recovery.triggerRecovery(id, 'machine.reconnected');
          }

          // Record local harness version and reset completion state for newly spawned nodes
          for (const act of result.applied) {
            if (act.action === 'spawn') {
              const node = result.updatedNodes.find((n) => n.id === act.nodeId);
              if (node) {
                const spawnedHarnessVersion =
                  node.hc.machine === 'local' && node.agent
                    ? await this.harnessUpdater
                        .getInstalledVersion(node.agent.client)
                        .catch(() => null)
                    : null;
                this.store.patchNodeRuntime(id, node.id, {
                  ...(spawnedHarnessVersion ? { harnessVersion: spawnedHarnessVersion } : {}),
                  completionIntent: { type: 'clear' },
                });
                this.bumpNodeStatusVersion(id, node.id);
              }
            }
          }

          // Escalate machine_offline items to Priority Inbox, and auto-resolve them once synced
          const openInbox = this.subs.listInbox(id);
          for (const entry of result.after) {
            if (entry.state === 'machine_offline') {
              const node = result.updatedNodes.find((n) => n.id === entry.nodeId);
              if (node && this.machines.isDisabled(node.hc.machine)) continue;
              if (
                !openInbox.some((it) => it.kind === 'machine_offline' && it.nodeId === entry.nodeId)
              ) {
                this.subs.createInboxItem({
                  missionId: id,
                  nodeId: entry.nodeId,
                  kind: 'machine_offline',
                  title: `Remote machine offline for node "${entry.nodeId}"`,
                  summary: entry.detail,
                  question: 'Authenticate or reconnect the remote machine, then re-run Reconcile.',
                });
              }
            } else if (entry.state === 'synced') {
              this.subs.autoResolveNodeStateItems({
                missionId: id,
                nodeId: entry.nodeId,
                reason:
                  'Auto-resolved: remote machine reconnected and node converged to synced via Reconcile.',
                kinds: ['machine_offline', 'drift'],
              });
            }
          }

          this.store.appendEvent({
            missionId: id,
            actorNode: 'operator:web',
            kind: 'reconcile.applied',
            payload: { applied: result.applied },
          });
          this.broadcastMissionEvent(id, { type: 'reconcile.applied', result });
        }

        return c.json(result);
      });

      app.post(`${prefix}/missions/:id/sync`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const missionFile = this.store.readMissionYaml(id);
        const machines = Array.from(new Set(missionFile.nodes.map((n) => n.hc.machine)));
        const synced: Array<{ machine: string; updated: boolean; sha256: string }> = [];
        const skillPathsByClient: Partial<Record<HarnessClient, string>> = Object.fromEntries(
          HARNESS_CLIENT_IDS.flatMap((cid) => {
            const rel = HARNESS_DESCRIPTORS[cid].skillsRelDir;
            return rel ? [[cid, `${rel}/muho/SKILL.md`]] : [];
          }),
        );
        try {
          const skillContent = this.store.readGlobalSkillMd();
          for (const m of machines) {
            if (m === 'local') {
              const localSkill = this.syncLocalMuhoSkill();
              synced.push({
                machine: 'local',
                updated: localSkill.updated,
                sha256: localSkill.sha256,
              });
              continue;
            }
            const res = await pushThinClientIfChanged({ hc: this.hc, machine: m });
            const clientsOnMachine = Array.from(
              new Set(
                missionFile.nodes
                  .filter((n) => n.hc.machine === m && n.agent?.client)
                  .map((n) => n.agent?.client as HarnessClient),
              ),
            );
            let syncedSkills = false;
            try {
              const skillRes = await this.skillSync.syncMachine(m, {
                ensureClients: clientsOnMachine,
              });
              syncedSkills = skillRes.online && !skillRes.error;
            } catch {
              syncedSkills = false;
            }
            if (!syncedSkills) {
              await syncRemoteFileIfChanged({
                hc: this.hc,
                machine: m,
                remotePath: '.agents/skills/muho/SKILL.md',
                content: skillContent,
              });
              for (const cl of clientsOnMachine) {
                const relSkill = skillPathsByClient[cl];
                if (relSkill) {
                  await syncRemoteFileIfChanged({
                    hc: this.hc,
                    machine: m,
                    remotePath: relSkill,
                    content: skillContent,
                  });
                }
              }
            }
            synced.push({ machine: m, updated: res.updated, sha256: res.sha256 });
          }
          return c.json({ ok: true, synced });
        } catch (err) {
          if (
            err instanceof HcRpcError &&
            (err.kind === 'unavailable' || err.kind === 'machine_unknown')
          ) {
            return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
          }
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            500,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/adopt`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        try {
          type AdoptItemInput = {
            address: string;
            node_id?: string;
            parent?: string | null;
            description?: string;
            space?: string;
            tag?: string;
            client?: HarnessClient | 'none' | 'auto';
            role?: string;
            node_role?: NodeRole;
            workspace?: string;
            bootstrap?: boolean;
          };
          const body = (await c.req.json()) as
            | { terminals: AdoptItemInput[]; bootstrap?: boolean }
            | AdoptItemInput;
          const defaultBootstrap = Boolean('bootstrap' in body && body.bootstrap);
          const items: AdoptItemInput[] =
            'terminals' in body && Array.isArray(body.terminals)
              ? body.terminals
              : [body as AdoptItemInput];
          if (items.length === 0) {
            return c.json(
              {
                error: {
                  kind: 'invalid_params',
                  message: 'Provide at least one terminal to adopt',
                },
              },
              400,
            );
          }

          const current = this.store.readMissionYaml(id);
          if (current.nodes.length + items.length > this.maxNodesPerMission) {
            return c.json(
              {
                error: {
                  kind: 'rate_limited',
                  message: `Adopting ${items.length} terminal(s) exceeds max_nodes_per_mission (${this.maxNodesPerMission})`,
                },
              },
              429,
            );
          }

          const seenAddrs = new Set<string>();
          const existingNodes = [...current.nodes];
          const existingIds = new Set(existingNodes.map((n) => n.id));
          const takenIds = new Set(existingNodes.map((n) => n.id));

          interface ResolvedAdoptItem {
            item: AdoptItemInput;
            live: HcTerminal;
            view: ReturnType<MuhoDaemon['parseHcTerminalView']>;
            nodeId: string;
            parentId: string | null;
            resolvedClient: HarnessClient | null;
            nodeRole?: NodeRole;
            bootstrap: boolean;
          }
          const resolvedItems: ResolvedAdoptItem[] = [];

          for (const item of items) {
            const addr = item.address?.trim();
            if (!addr) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: 'Each adopted terminal requires a non-empty address',
                  },
                },
                400,
              );
            }
            if (seenAddrs.has(addr)) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Duplicate terminal address "${addr}" in adopt request`,
                  },
                },
                400,
              );
            }
            seenAddrs.add(addr);

            let live: HcTerminal;
            try {
              live = await this.hc.terminalGet(addr);
            } catch {
              return c.json(
                { error: { kind: 'not_found', message: `hc terminal "${addr}" not found` } },
                404,
              );
            }
            if (live.state !== 'live') {
              return c.json(
                {
                  error: {
                    kind: 'conflict',
                    message: `hc terminal "${addr}" is not live (state=${live.state})`,
                  },
                },
                409,
              );
            }
            const existingMission = live.labels['muho.mission'];
            if (existingMission && existingMission !== id) {
              return c.json(
                {
                  error: {
                    kind: 'conflict',
                    message: `Terminal "${addr}" is already managed by mission "${existingMission}" (node "${live.labels['muho.node'] ?? '?'}")`,
                  },
                },
                409,
              );
            }
            if (
              existingMission === id &&
              live.labels['muho.node'] &&
              existingIds.has(live.labels['muho.node'])
            ) {
              return c.json(
                {
                  error: {
                    kind: 'conflict',
                    message: `Terminal "${addr}" is already attached to node "${live.labels['muho.node']}" in mission "${id}"`,
                  },
                },
                409,
              );
            }

            const view = this.parseHcTerminalView(live);
            const nodeId = item.node_id?.trim() || this.suggestAdoptedNodeId(view, takenIds);
            if (!/^[a-zA-Z0-9_-]+$/.test(nodeId)) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Invalid node ID "${nodeId}" (must contain only letters, digits, underscores, or hyphens)`,
                  },
                },
                400,
              );
            }
            if (takenIds.has(nodeId)) {
              return c.json(
                {
                  error: {
                    kind: 'conflict',
                    message: `Node "${nodeId}" already exists in mission "${id}"`,
                  },
                },
                409,
              );
            }

            let resolvedClient: HarnessClient | null = null;
            const rawClient = typeof item.client === 'string' ? item.client.trim() : undefined;
            if (rawClient === 'none') {
              resolvedClient = null;
            } else if (rawClient && rawClient !== 'auto') {
              const parsedClient = HarnessClientSchema.safeParse(rawClient);
              if (!parsedClient.success) {
                return c.json(
                  {
                    error: {
                      kind: 'invalid_params',
                      message: `Invalid harness client "${rawClient}" for "${nodeId}"`,
                    },
                  },
                  400,
                );
              }
              resolvedClient = parsedClient.data;
            } else {
              resolvedClient = view.detectedClient;
            }

            let validatedNodeRole: NodeRole | undefined;
            if (item.node_role !== undefined) {
              const parsedRole = NodeRoleSchema.safeParse(item.node_role);
              if (!parsedRole.success) {
                return c.json(
                  {
                    error: {
                      kind: 'invalid_params',
                      message: `Invalid node_role "${String(item.node_role)}" for "${nodeId}"`,
                    },
                  },
                  400,
                );
              }
              validatedNodeRole = parsedRole.data;
            }

            const parentId = item.parent?.trim() ? item.parent.trim() : null;
            if (parentId === nodeId) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Node "${nodeId}" cannot be its own parent`,
                  },
                },
                400,
              );
            }

            takenIds.add(nodeId);
            resolvedItems.push({
              item,
              live,
              view,
              nodeId,
              parentId,
              resolvedClient,
              nodeRole: validatedNodeRole,
              bootstrap: item.bootstrap ?? defaultBootstrap,
            });
          }

          // Validate parent references across existing mission + batch and topologically sort parents before children
          const batchById = new Map(resolvedItems.map((entry) => [entry.nodeId, entry]));
          for (const entry of resolvedItems) {
            if (
              entry.parentId &&
              !existingIds.has(entry.parentId) &&
              !batchById.has(entry.parentId)
            ) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Parent node "${entry.parentId}" not found in mission "${id}" or adopt batch`,
                  },
                },
                400,
              );
            }
          }

          const ordered: ResolvedAdoptItem[] = [];
          const remaining = new Map(resolvedItems.map((entry) => [entry.nodeId, entry]));
          const placedIds = new Set(existingIds);
          while (remaining.size > 0) {
            let progressed = false;
            for (const [candidateId, entry] of remaining) {
              if (!entry.parentId || placedIds.has(entry.parentId)) {
                ordered.push(entry);
                placedIds.add(candidateId);
                remaining.delete(candidateId);
                progressed = true;
              }
            }
            if (!progressed) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Cycle detected in adopt batch parent topology: ${Array.from(remaining.keys()).join(', ')}`,
                  },
                },
                400,
              );
            }
          }

          const prepared: Array<{
            node: NodeConfig;
            live: HcTerminal;
            bootstrap: boolean;
          }> = [];

          for (const entry of ordered) {
            const { item, live, view, nodeId, parentId, resolvedClient, nodeRole, bootstrap } =
              entry;
            if (computeTreeDepth(existingNodes, parentId) > this.maxTreeDepth) {
              return c.json(
                {
                  error: {
                    kind: 'invalid_params',
                    message: `Adopting node "${nodeId}" exceeds max_tree_depth (${this.maxTreeDepth})`,
                  },
                },
                400,
              );
            }

            const defaultDesc =
              view.title?.trim() ||
              (view.foreground?.argv && view.foreground.argv.length > 0
                ? view.foreground.argv.join(' ')
                : view.argv.length > 0
                  ? view.argv.join(' ')
                  : '') ||
              `Adopted hc terminal (${live.address})`;
            const effectiveWorkspace =
              item.workspace?.trim() || view.effectiveCwd || live.cwd || '.';
            const node = NodeConfigSchema.parse({
              id: nodeId,
              description: item.description?.trim() || defaultDesc,
              parent: parentId,
              ...(nodeRole ? { node_role: nodeRole } : {}),
              ownership: 'adopted',
              hc: {
                machine: view.machine,
                space: item.space?.trim() || view.herdrSpaceName || id,
                tag: item.tag?.trim() || view.herdrTag || nodeId,
                address: live.address,
              },
              workspace: {
                path: effectiveWorkspace,
                isolation: 'none',
              },
              agent: resolvedClient
                ? {
                    client: resolvedClient,
                    session_id: null,
                    role: item.role?.trim() || item.description?.trim() || view.herdrTag || nodeId,
                  }
                : null,
            });
            existingNodes.push(node);
            prepared.push({ node, live, bootstrap });
          }

          const missionRow = this.store.getMissionRow(id);
          const adoptedRows = [];
          const bootstrappedIds: string[] = [];
          const nodeEnvPaths: Record<string, string> = {};
          for (const { node, live, bootstrap } of prepared) {
            await this.hc.terminalLabel(
              live.address,
              buildManagedLabels(id, node, {
                forLabelUpdate: true,
                preserveHerdrLabels: true,
              }),
            );
            this.store.addNodeToMission(id, node);
            const adoptedHarnessVersion =
              node.hc.machine === 'local' && node.agent
                ? await this.harnessUpdater.getInstalledVersion(node.agent.client).catch(() => null)
                : null;
            const adoptCompletionIntent = reduceCompletionIntent(null, {
              kind: 'hc_live',
              live: live.state === 'live',
              shellFallback: false,
              status: live.status?.state ?? null,
            });
            this.store.patchNodeRuntime(id, node.id, {
              address: live.address,
              effectiveWorkspacePath: node.workspace.path,
              reconcileState: 'synced',
              hcStatus: live.status?.state ?? 'idle',
              lastTurn: live.turn,
              completionIntent: adoptCompletionIntent,
              ...(adoptedHarnessVersion ? { harnessVersion: adoptedHarnessVersion } : {}),
            });
            this.bumpNodeStatusVersion(id, node.id);
            this.terminalAddrToNode.set(live.address, { missionId: id, nodeId: node.id });
            if (node.agent) {
              const envPath = await this.stageAdoptedNodeEnv(id, node.id, node.hc.machine).catch(
                () => null,
              );
              if (envPath) {
                nodeEnvPaths[node.id] = envPath;
              }
              if (bootstrap) {
                const missionLabel = missionRow?.name ? `"${missionRow.name}" (${id})` : id;
                const bootstrapMsg = [
                  `You have been adopted into Muho Mission ${missionLabel} as node "${node.id}" (parent: ${node.parent ?? 'none (root)'}, role: ${node.agent.role}).`,
                  `Your live session stays running with zero restart. Because this shell started before adoption, run Muho CLI commands as your node identity using:`,
                  `  muho --as ${id}/${node.id} <command>`,
                  `Run \`muho --as ${id}/${node.id} context\` first to inspect mission background, workspace paths, and the live node tree.`,
                ].join('\n');
                this.delivery.enqueueMessage({
                  missionId: id,
                  fromNode: 'system:adopt',
                  toNode: node.id,
                  content: bootstrapMsg,
                  kind: 'notice',
                  expectsReply: false,
                });
                bootstrappedIds.push(node.id);
              }
            }
            this.store.appendEvent({
              missionId: id,
              actorNode: 'operator:web',
              targetNode: node.id,
              kind: 'node.adopted',
              payload: {
                address: live.address,
                machine: node.hc.machine,
                space: node.hc.space,
                tag: node.hc.tag,
                cwd: node.workspace.path,
                parent: node.parent,
                client: node.agent?.client ?? null,
                nodeRole: node.node_role ?? 'normal',
                bootstrapped: Boolean(node.agent && bootstrap),
              },
            });
            this.broadcastMissionEvent(id, {
              type: 'node.added',
              nodeId: node.id,
              adopted: true,
              address: live.address,
            });
            adoptedRows.push(this.store.getNodeRow(id, node.id));
          }

          return c.json(
            {
              ok: true,
              node: adoptedRows[0] ?? null,
              adopted: adoptedRows,
              bootstrapped: bootstrappedIds,
              nodeEnvPaths,
            },
            201,
          );
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.get(`${prefix}/missions/:id/nodes/:nid/terminal-read`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const nodeRow = this.store.getNodeRow(id, nid);
        if (!nodeRow) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        if (!nodeRow.hcAddress) {
          return c.json(
            { error: { kind: 'conflict', message: `Node "${nid}" has no attached hc terminal` } },
            409,
          );
        }
        const rawLines = Number.parseInt(c.req.query('lines') ?? '80', 10);
        const lines = Number.isFinite(rawLines) ? Math.min(Math.max(rawLines, 1), 1000) : 80;
        try {
          const text = await this.hc.terminalRead(nodeRow.hcAddress, lines);
          return c.json({
            node_id: nid,
            address: nodeRow.hcAddress,
            lines,
            text,
          });
        } catch (err) {
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            502,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        try {
          const body = (await c.req.json()) as {
            node?: NodeConfig;
            spawn?: boolean;
            command?: string;
          } & Record<string, unknown>;
          const node = NodeConfigSchema.parse(body.node ?? body);
          const current = this.store.readMissionYaml(id);
          if (current.nodes.length >= this.maxNodesPerMission) {
            return c.json(
              {
                error: {
                  kind: 'rate_limited',
                  message: `Mission "${id}" reached max_nodes_per_mission (${this.maxNodesPerMission})`,
                },
              },
              429,
            );
          }
          if (computeTreeDepth(current.nodes, node.parent) > this.maxTreeDepth) {
            return c.json(
              {
                error: {
                  kind: 'invalid_params',
                  message: `Adding node "${node.id}" exceeds max_tree_depth (${this.maxTreeDepth})`,
                },
              },
              400,
            );
          }

          this.store.addNodeToMission(id, node);
          this.store.appendEvent({
            missionId: id,
            actorNode: 'operator:web',
            targetNode: node.id,
            kind: 'node.added',
            payload: { machine: node.hc.machine, parent: node.parent },
          });

          if (body.spawn) {
            const herdrSpaceByName = await this.getHerdrSpaceMap();
            const rec = await reconcileMission({
              missionId: id,
              desiredNodes: this.store.readMissionYaml(id).nodes,
              idleReleased: this.idleReleasedNodes(id),
              hc: this.hc,
              effectiveWorkspaces: this.initialWorkspaces(id),
              herdrSpaceByName,
              herdrSync: this.activeHerdrSync,
              resolveLaunch: (ctx) => this.buildLaunchForNode(ctx),
            });
            for (const entry of rec.after) {
              if (entry.state === 'orphaned') continue;
              const updatedNode = rec.updatedNodes.find((n) => n.id === entry.nodeId);
              const resolvedAddr = updatedNode?.hc.address ?? entry.hcAddress;
              this.store.patchNodeRuntime(id, entry.nodeId, {
                address: resolvedAddr,
                effectiveWorkspacePath: rec.effectiveWorkspaces[entry.nodeId],
                reconcileState: entry.state,
              });
              if (resolvedAddr) {
                this.terminalAddrToNode.set(resolvedAddr, { missionId: id, nodeId: entry.nodeId });
              }
            }
            for (const act of rec.applied) {
              if (act.action === 'spawn' || act.action === 'resume') {
                this.recentNodeLaunchAt.set(`${id}:${act.nodeId}`, Date.now());
                const spawnedCfg = rec.updatedNodes.find((n) => n.id === act.nodeId);
                if (spawnedCfg?.agent && act.hcAddress) {
                  this.scheduleStartupTrustProbe(
                    { kind: 'node', missionId: id, nodeId: act.nodeId },
                    act.hcAddress,
                  );
                }
                if (spawnedCfg) {
                  const spawnedHarnessVersion =
                    spawnedCfg.hc.machine === 'local' && spawnedCfg.agent
                      ? await this.harnessUpdater
                          .getInstalledVersion(spawnedCfg.agent.client)
                          .catch(() => null)
                      : null;
                  if (spawnedHarnessVersion) {
                    this.store.patchNodeRuntime(id, spawnedCfg.id, {
                      harnessVersion: spawnedHarnessVersion,
                    });
                  }
                }
                if (
                  act.nodeId === node.id &&
                  node.agent === null &&
                  typeof body.command === 'string' &&
                  body.command.trim().length > 0 &&
                  act.hcAddress
                ) {
                  await this.hc
                    .terminalSend({
                      terminal: act.hcAddress,
                      text: `${body.command.trim()}\n`,
                    })
                    .catch(() => null);
                }
              }
            }
          }

          this.broadcastMissionEvent(id, { type: 'node.added', nodeId: node.id });
          return c.json({ ok: true, node: this.store.getNodeRow(id, node.id) }, 201);
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/reorder`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json({ error: { kind: 'not_found', message: `Mission "${id}" not found` } }, 404);
        }
        try {
          const body = (await c.req.json()) as { ordered_ids?: unknown };
          if (
            !Array.isArray(body.ordered_ids) ||
            !body.ordered_ids.every((x): x is string => typeof x === 'string' && x.length > 0)
          ) {
            return c.json(
              {
                error: {
                  kind: 'invalid_params',
                  message: 'ordered_ids must be an array of non-empty node IDs',
                },
              },
              400,
            );
          }
          const updated = this.store.reorderNodesInMission(id, body.ordered_ids);
          const orderedIds = updated.nodes.map((n) => n.id);
          this.broadcastMissionEvent(id, { type: 'nodes.reordered', orderedIds });
          return c.json({ ok: true, ordered_ids: orderedIds });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.patch(`${prefix}/missions/:id/nodes/:nid`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const existing = this.store.getNodeRow(id, nid);
        if (!existing) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        try {
          const body = (await c.req.json()) as {
            name?: string | null;
            description?: string;
            parent?: string | null;
            hc?: { machine?: string; space?: string; tag?: string };
            workspace?: {
              path?: string;
              isolation?: 'none' | 'git-worktree';
              inherit_from?: string;
            };
            agent?: {
              client?: HarnessClient;
              role?: string;
              config?: { model?: string; effort?: EffortLevel };
            };
            permissions?: NodePermissions | null;
            restart?: boolean;
          };
          if (body.permissions !== undefined && body.permissions !== null) {
            body.permissions = NodePermissionsSchema.parse(body.permissions);
          }
          const updatedMission = this.store.updateNodeInMission(id, nid, body);
          const updatedCfg = updatedMission.nodes.find((n) => n.id === nid);
          if (updatedCfg && updatedCfg.parent !== existing.parentId) {
            this.delivery.cancelPendingFrom(id, 'system:topology', nid);
          }
          const clientChanged = Boolean(
            existing.client &&
              updatedCfg?.agent?.client &&
              existing.client !== updatedCfg.agent.client,
          );
          const prevConfigJson = existing.configJson ?? null;
          const nextConfigJson = updatedCfg?.agent ? JSON.stringify(updatedCfg.agent) : null;
          const workspaceChanged = Boolean(
            updatedCfg && nodeWorkspaceChanged(existing, updatedCfg),
          );
          const workspaceSessionReset =
            (updatedCfg?.agent?.client === 'omp' || updatedCfg?.agent?.client === 'mcode') &&
            workspaceChanged;
          if (workspaceSessionReset) {
            this.bindings.reset(this.store.getNodeRow(id, nid)!);
          }
          const runtimeChanged =
            clientChanged || prevConfigJson !== nextConfigJson || workspaceChanged;
          let restarted = false;

          if (updatedCfg && body.restart) {
            await this.restartOrResumeNode(id, nid, {
              forceFresh: clientChanged || workspaceSessionReset,
            });
            restarted = true;
          } else if (updatedCfg && existing.hcAddress) {
            if (updatedCfg.hc.machine !== existing.hcMachine) {
              this.store.patchNodeRuntime(id, nid, { reconcileState: 'drifted' });
            } else if (
              updatedCfg.hc.space !== existing.hcSpace ||
              updatedCfg.hc.tag !== existing.hcTag ||
              (updatedCfg.parent ?? null) !== (existing.parentId ?? null)
            ) {
              const herdrSpaceByName = await this.getHerdrSpaceMap();
              await this.hc
                .terminalLabel(
                  existing.hcAddress,
                  buildManagedLabels(id, updatedCfg, {
                    forLabelUpdate: true,
                    herdrSpaceId: herdrSpaceByName[updatedCfg.hc.space],
                  }),
                )
                .catch(() => {});
            }
          }
          this.store.appendEvent({
            missionId: id,
            actorNode: 'operator:web',
            targetNode: nid,
            kind: 'node.updated',
            payload: {
              ...(body as Record<string, unknown>),
              clientChanged,
              restarted,
            },
          });
          this.broadcastMissionEvent(id, { type: 'node.updated', nodeId: nid });
          return c.json({
            ok: true,
            node: this.store.getNodeRow(id, nid),
            restarted,
            clientChanged,
            needsRestart: !restarted && runtimeChanged && Boolean(existing.hcAddress),
          });
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.delete(`${prefix}/missions/:id/nodes/:nid`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const killTerminal = c.req.query('kill_terminal') === 'true';
        const existing = this.store.getNodeRow(id, nid);
        if (!existing) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        try {
          await this.archives.removeActiveNode(id, nid, 'deleted');
        } catch (err) {
          return c.json(
            {
              error: {
                kind: 'conflict',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            409,
          );
        }
        this.delivery.cancelPendingTo(id, nid);
        this.cleanupNodeEnvFile(id, nid);
        this.auth.revokeNodeTokens(id, nid);
        if (killTerminal && existing.hcAddress) {
          await this.killAndCleanManagedTerminal(existing.hcAddress);
          if (this.syncHerdrApp && existing.ownership !== 'adopted') {
            await this.herdrSync
              .removeTerminalFromHerdrSpace({
                machine: existing.hcMachine,
                address: existing.hcAddress,
              })
              .catch(() => {});
          }
        } else if (existing.hcAddress) {
          // Detach cleanly by stripping Muho labels while preserving Herdr Space/Tab placement
          await stripMuhoLabels(this.hc, existing.hcAddress).catch(() => {});
        }
        if (existing.hcAddress) {
          this.cancelStartupTrustProbe(existing.hcAddress);
          this.terminalAddrToNode.delete(existing.hcAddress);
        }
        this.subs.autoResolveNodeStateItems({
          missionId: id,
          nodeId: nid,
          reason: 'Auto-resolved: node removed from mission',
          includeNeedHuman: true,
        });
        this.store.appendEvent({
          missionId: id,
          actorNode: 'operator:web',
          targetNode: nid,
          kind: 'node.removed',
          payload: { killTerminal },
        });
        this.broadcastMissionEvent(id, { type: 'node.removed', nodeId: nid });
        return c.json({ ok: true, removed: nid });
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/seen`, async (c) => {
        const authDetail = c.get('operatorAuth' as never) as { role?: string } | undefined;
        if (authDetail?.role === 'superagent') {
          return c.json(
            {
              error: {
                kind: 'forbidden',
                message: 'Only human Operator/UI clients may acknowledge node completions',
              },
            },
            403,
          );
        }
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const rawBody = await c.req.json().catch(() => null);
        const body =
          rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
            ? (rawBody as { completionId?: unknown; completion_id?: unknown })
            : null;
        const candidate = body?.completionId ?? body?.completion_id;
        if (!isValidCompletionId(candidate)) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: 'completionId must be a non-empty printable string (1-128 chars)',
              },
            },
            400,
          );
        }
        const res = this.store.markNodeCompletionSeen(id, nid, candidate);
        if (res.outcome === 'not_found') {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        const statusVersion = this.getNodeStatusVersion(id, nid);
        if (res.outcome === 'updated') {
          this.broadcastMissionEvent(id, {
            type: 'node.seen',
            nodeId: nid,
            completionId: res.completionId,
            seenCompletionId: res.seenCompletionId,
            statusVersion,
            daemonInstanceId: this.daemonInstanceId,
          });
          this.broadcastSystemEvent({
            type: 'mission.node_seen',
            missionId: id,
            nodeId: nid,
            completionId: res.completionId,
            seenCompletionId: res.seenCompletionId,
            statusVersion,
            daemonInstanceId: this.daemonInstanceId,
          });
          return c.json({
            ok: true,
            updated: true,
            completionId: res.completionId,
            seenCompletionId: res.seenCompletionId,
            statusVersion,
            daemonInstanceId: this.daemonInstanceId,
          });
        }
        if (res.outcome === 'already_seen') {
          return c.json({
            ok: true,
            updated: false,
            alreadySeen: true,
            completionId: res.completionId,
            seenCompletionId: res.seenCompletionId,
            statusVersion,
            daemonInstanceId: this.daemonInstanceId,
          });
        }
        return c.json({
          ok: false,
          updated: false,
          stale: true,
          completionId: res.completionId,
          seenCompletionId: res.seenCompletionId,
          statusVersion,
          daemonInstanceId: this.daemonInstanceId,
        });
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/ensure-alive`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const nodeRow = this.store.getNodeRow(id, nid);
        if (!nodeRow) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        try {
          const res = await this.ensureAgentNodeAlive(id, nid, { trigger: 'ui_enter' });
          return c.json(res);
        } catch (err) {
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            500,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/resume`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const nodeRow = this.store.getNodeRow(id, nid);
        if (!nodeRow) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        const body = (await c.req.json().catch(() => ({}))) as {
          sessionId?: string;
          bindingVersion?: number;
          fresh?: boolean;
          cmd?: string;
          workspace?: string;
        };
        try {
          if (body.sessionId !== undefined && !nodeRow.client) {
            return c.json({ error: { kind: 'invalid_params', message: 'Expected an Agent Node.' } }, 400);
          }
          if (nodeRow.client === null && (body.cmd !== undefined || body.workspace !== undefined)) {
            const trimmedCmd = body.cmd?.trim();
            this.store.updateNodeInMission(id, nid, {
              ...(body.cmd !== undefined
                ? {
                    cmd: trimmedCmd || null,
                    description: trimmedCmd ? `Terminal: ${trimmedCmd}` : 'Pure terminal node',
                  }
                : {}),
              ...(body.workspace?.trim() ? { workspace: { path: body.workspace.trim() } } : {}),
            });
          }
          if (body.sessionId !== undefined &&
              (!isSessionId(body.sessionId) || body.fresh || !Number.isSafeInteger(body.bindingVersion))) {
            return c.json({ error: { kind: 'invalid_params', message: 'Expected a main session ID and binding version.' } }, 400);
          }
          const res = await this.restartOrResumeNode(id, nid, {
            forceFresh: Boolean(body.fresh), sessionId: body.sessionId, bindingVersion: body.bindingVersion,
          });
          this.store.appendEvent({
            missionId: id,
            actorNode: 'operator:web',
            targetNode: nid,
            kind: 'node.resumed',
            payload: { address: res.address, sessionId: res.sessionId, action: res.action },
          });
          this.broadcastMissionEvent(id, {
            type: 'node.resumed',
            nodeId: nid,
            address: res.address,
          });
          return c.json({
            ok: true,
            address: res.address,
            session_id: res.sessionId,
            action: res.action,
          });
        } catch (err) {
          if (err instanceof SessionConflict) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          if (
            err instanceof HcRpcError &&
            (err.kind === 'unavailable' || err.kind === 'machine_unknown')
          ) {
            return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
          }
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            500,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/delivery-hold`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const body = await c.req.json().catch(() => null);
        const taking = body?.action === 'take';
        if (!taking && (body?.action !== 'release' || typeof body.hold_id !== 'string' || !body.hold_id)) {
          return c.json({ error: { kind: 'invalid_params', message: '需要接管或指定回交凭据' } }, 400);
        }
        try {
          const hold = await this.delivery.setDeliveryHold(id, nid, taking ? null : body.hold_id);
          this.broadcastMissionEvent(id, { type: 'node.updated', nodeId: nid });
          return c.json({ delivery_hold: hold });
        } catch (err) {
          if (err instanceof InvalidTargetError) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          throw err;
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/send`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const body = (await c.req.json()) as {
          content: string;
          from?: string;
          urgent?: boolean;
          expects_reply?: boolean;
          kind?: 'task' | 'report' | 'request' | 'review' | 'steer' | 'notice';
          origin_entry_ids?: string[];
          idempotency_key?: string;
        };
        const isSuperAgentSender = isSuperAgentRequest(c);
        const effectiveFrom = sanitizeOperatorSender(
          body.from,
          isSuperAgentSender,
          c.req.header('x-muho-actor'),
        );
        try {
          const input = {
            missionId: id,
            fromNode: effectiveFrom,
            toNode: nid,
            content: body.content,
            urgent: body.urgent,
            expectsReply: body.expects_reply,
            kind: body.kind,
          };
          if (!isSuperAgentSender && (body.origin_entry_ids !== undefined || body.idempotency_key !== undefined)) {
            throw new RouterInputError('Origin and action keys require a SuperAgent sender');
          }
          const receipt = isSuperAgentSender
            ? this.superagent.dispatch(this.delivery, input, body.origin_entry_ids,
                body.idempotency_key ?? c.req.header('Idempotency-Key'))
            : this.delivery.enqueueMessage(input);
          if (!isSuperAgentSender) this.memory.recordDirect(receipt.message_id, input.content);
          return c.json(receipt, 202);
        } catch (err) {
          if (err instanceof RouterInputError) {
            return c.json({ error: { kind: err.conflict ? 'conflict' : 'invalid_params', message: err.message } },
              err.conflict ? 409 : 400);
          }
          if (err instanceof RateLimitedError) {
            return c.json({ error: { kind: err.kind, message: err.message, hint: err.hint } }, 429);
          }
          if (err instanceof InvalidTargetError) {
            return c.json({ error: { kind: err.kind, message: err.message, hint: err.hint } }, 400);
          }
          return c.json(
            {
              error: {
                kind: 'not_found',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            404,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/terminal-exec`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const body = (await c.req.json().catch(() => ({}))) as {
          command?: string;
          from?: string;
        };
        const command = typeof body.command === 'string' ? body.command : '';
        if (!command.trim()) {
          return c.json(
            { error: { kind: 'invalid_params', message: 'Missing required command' } },
            400,
          );
        }
        const targetRow = this.store.getNodeRow(id, nid);
        if (!targetRow) {
          return c.json(
            { error: { kind: 'not_found', message: `Node "${nid}" not found in mission "${id}"` } },
            404,
          );
        }
        if (targetRow.client !== null) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: `Node "${nid}" is an Agent node (${targetRow.client}); \`muho terminal exec\` only applies to Pure Terminal nodes`,
                hint: `Use \`muho send ${nid} "<message>"\` to send messages to Agent nodes.`,
              },
            },
            400,
          );
        }
        if (targetRow.reconcileState === 'machine_offline') {
          return c.json(
            {
              error: {
                kind: 'machine_offline',
                message: `Machine "${targetRow.hcMachine}" for terminal "${nid}" is currently offline`,
              },
            },
            503,
          );
        }
        if (!targetRow.hcAddress) {
          return c.json(
            {
              error: {
                kind: 'conflict',
                message: `Node "${nid}" has no live hc terminal attached`,
              },
            },
            409,
          );
        }
        try {
          const liveTerm = await this.hc.terminalGet(targetRow.hcAddress);
          if (liveTerm.state !== 'live') {
            return c.json(
              {
                error: {
                  kind: 'conflict',
                  message: `Terminal "${nid}" (${targetRow.hcAddress}) is not live (state=${liveTerm.state})`,
                },
              },
              409,
            );
          }
          await this.hc.terminalSend({
            terminal: targetRow.hcAddress,
            text: command,
          });
          const normalized = command.replace(/\s+/g, ' ').trim();
          const preview =
            normalized.length <= 140 ? normalized : `${normalized.slice(0, 139).trimEnd()}…`;
          this.store.appendEvent({
            missionId: id,
            actorNode: sanitizeOperatorSender(
              body.from,
              isSuperAgentRequest(c),
              c.req.header('x-muho-actor'),
            ),
            targetNode: nid,
            kind: 'terminal.exec',
            payload: {
              address: targetRow.hcAddress,
              preview,
              bytes: Buffer.byteLength(command, 'utf8'),
            },
          });
          return c.json({
            ok: true,
            node_id: nid,
            address: targetRow.hcAddress,
            preview,
          });
        } catch (err) {
          if (
            err instanceof HcRpcError &&
            (err.kind === 'unavailable' || err.kind === 'machine_unknown')
          ) {
            return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
          }
          return c.json(
            { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
            502,
          );
        }
      });

      app.get(`${prefix}/missions/:id/files/list`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const relPath = c.req.query('path') ?? '';
        const showHidden = c.req.query('hidden') === '1' || c.req.query('hidden') === 'true';
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          const result = await this.missionFiles.listDirectory({
            resolvedRoot,
            relPath,
            showHidden,
          });
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), result, {
            'Cache-Control': 'private, no-cache',
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  ...(err.path !== undefined ? { path: err.path } : {}),
                },
              },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.get(`${prefix}/missions/:id/files/read`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const relPath = c.req.query('path') ?? '';
        const externalPath = (c.req.query('external_path') ?? '').trim();
        const ifNoneMatch = c.req.header('if-none-match');
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          const result = externalPath
            ? await this.missionFiles.readExternalFileCached({
                scope: resolvedRoot.scope,
                machine: resolvedRoot.machine,
                externalPath,
                ifNoneMatch,
              })
            : await this.missionFiles.readFileCached({
                resolvedRoot,
                relPath,
                ifNoneMatch,
              });
          if (result.notModified) {
            return new Response(null, {
              status: 304,
              headers: {
                ETag: result.etag,
                'Cache-Control': 'private, no-cache',
                Vary: 'Accept-Encoding',
              },
            });
          }
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), result.data, {
            'Cache-Control': 'private, no-cache',
            ...(result.etag ? { ETag: result.etag } : {}),
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  ...(err.path !== undefined ? { path: err.path } : {}),
                },
              },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.put(`${prefix}/missions/:id/files/write`, async (c) => {
        const id = c.req.param('id');
        let body: Record<string, unknown>;
        try {
          body = (await c.req.json()) as Record<string, unknown>;
        } catch {
          return c.json(
            { error: { kind: 'invalid_path', message: '无效的 JSON 请求体' } },
            400,
          );
        }
        const rawScope = typeof body?.scope === 'string' ? body.scope.trim() : '';
        const relPath = typeof body?.path === 'string' ? body.path : '';
        const content = body?.content;
        const expectedMtimeMs =
          typeof body?.expectedMtimeMs === 'number' && Number.isFinite(body.expectedMtimeMs)
            ? body.expectedMtimeMs
            : undefined;
        const force = body?.force === true;

        if (typeof content !== 'string') {
          return c.json(
            { error: { kind: 'invalid_path', message: '缺少文本字段 content' } },
            400,
          );
        }
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          const result = await this.missionFiles.writeFile({
            resolvedRoot,
            relPath,
            content,
            expectedMtimeMs,
            force,
          });
          if (rawScope.startsWith('node:')) this.papers.noteChange(id, rawScope.slice(5));
          return c.json(result, 200, {
            'Cache-Control': 'no-store',
            ...(result.etag ? { ETag: result.etag } : {}),
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  ...(err.path !== undefined ? { path: err.path } : {}),
                  ...(err.meta?.mtimeMs !== undefined ? { mtimeMs: err.meta.mtimeMs } : {}),
                  ...(err.meta?.size !== undefined ? { size: err.meta.size } : {}),
                },
              },
              err.httpStatus as 400 | 403 | 404 | 409 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.get(`${prefix}/missions/:id/files/raw-image`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const relPath = c.req.query('path') ?? '';
        const externalPath = (c.req.query('external_path') ?? '').trim();
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          const result = externalPath
            ? await this.missionFiles.readExternalRawImage({
                machine: resolvedRoot.machine,
                externalPath,
              })
            : await this.missionFiles.readRawImage({
                resolvedRoot,
                relPath,
              });
          return new Response(Buffer.from(result.bytes), {
            status: 200,
            headers: {
              'Content-Type': result.mime,
              'Cache-Control': 'private, max-age=60',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  ...(err.path !== undefined ? { path: err.path } : {}),
                },
              },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      const readDocument = async (c: Context, format: 'html' | 'excalidraw') => {
        const id = c.req.param('id') ?? '';
        const rawScope = (c.req.query('scope') ?? '').trim();
        const relPath = c.req.query('path') ?? '';
        const externalPath = (c.req.query('external_path') ?? '').trim();
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          let result;
          if (format === 'excalidraw') {
            result = await this.missionFiles.readExcalidraw({ resolvedRoot, relPath, externalPath });
          } else if (externalPath) {
            result = await this.missionFiles.readExternalRawHtml({
              machine: resolvedRoot.machine,
              externalPath,
            });
          } else {
            result = await this.missionFiles.readRawHtml({ resolvedRoot, relPath });
          }
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), result, {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  ...(err.path !== undefined ? { path: err.path } : {}),
                },
              },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      };
      app.get(`${prefix}/missions/:id/files/raw-html`, (c) => readDocument(c, 'html'));
      app.get(`${prefix}/missions/:id/files/raw-excalidraw`, (c) => readDocument(c, 'excalidraw'));

      app.get(`${prefix}/missions/:id/files/download`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const relPath = c.req.query('path') ?? '';
        const externalPath = (c.req.query('external_path') ?? '').trim();
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          const result = externalPath
            ? await this.missionFiles.prepareExternalDownload({
                machine: resolvedRoot.machine,
                externalPath,
              })
            : await this.missionFiles.prepareDownload({
                resolvedRoot,
                relPath,
              });
          const asciiFallback = result.name
            .replace(/[^\x20-\x7e]/g, '_')
            .replace(/["\\;\r\n]/g, '_')
            .trim() || 'download';
          const encodedUtf8Name = encodeURIComponent(result.name).replace(
            /[!'()*]/g,
            (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
          );
          const headers: Record<string, string> = {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8Name}`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Muho-Filename': encodedUtf8Name,
            'X-Muho-Total-Size': String(result.size),
            'Accept-Ranges': result.kind === 'local_file' ? 'bytes' : 'none',
          };

          const rangeHeader = c.req.header('range')?.trim() ?? '';
          if (rangeHeader && result.kind === 'local_file' && result.size > 0) {
            const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
            if (!match || (!match[1] && !match[2])) {
              return new Response('Invalid Range', {
                status: 416,
                headers: { 'Content-Range': `bytes */${result.size}` },
              });
            }
            let start: number;
            let end: number;
            if (!match[1]) {
              const suffixLen = Number.parseInt(match[2] ?? '', 10);
              if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
                return new Response('Invalid Range', {
                  status: 416,
                  headers: { 'Content-Range': `bytes */${result.size}` },
                });
              }
              start = Math.max(0, result.size - suffixLen);
              end = result.size - 1;
            } else {
              start = Number.parseInt(match[1], 10);
              end = match[2] ? Math.min(Number.parseInt(match[2], 10), result.size - 1) : result.size - 1;
            }
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= result.size || start > end) {
              return new Response('Range Not Satisfiable', {
                status: 416,
                headers: { 'Content-Range': `bytes */${result.size}` },
              });
            }
            const chunkLen = end - start + 1;
            headers['Content-Range'] = `bytes ${start}-${end}/${result.size}`;
            headers['Content-Length'] = String(chunkLen);
            return new Response(Bun.file(result.realPath).slice(start, end + 1), {
              status: 206,
              headers,
            });
          }

          headers['Content-Length'] = String(result.size);
          if (result.kind === 'local_file') {
            return new Response(Bun.file(result.realPath), {
              status: 200,
              headers,
            });
          }
          return new Response(Buffer.from(result.bytes), {
            status: 200,
            headers,
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  ...(err.path !== undefined ? { path: err.path } : {}),
                },
              },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/attachments`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const node = this.store.getNodeRow(id, nid);
        if (!node) {
          return c.json({ error: { kind: 'not_found', message: 'Node not found' } }, 404);
        }
        if (Number(c.req.header('content-length')) > MAX_ATTACHMENT_BYTES) {
          return c.json(
            { error: { kind: 'payload_too_large', message: 'File exceeds 16 MiB limit' } },
            413,
          );
        }
        let name: string;
        let machine: string;
        let address: string;
        try {
          name = decodeURIComponent(c.req.header('x-muho-filename') ?? '');
          machine = decodeURIComponent(c.req.header('x-muho-machine') ?? '');
          address = decodeURIComponent(c.req.header('x-muho-address') ?? '');
        } catch {
          return c.json({ error: { kind: 'invalid_argument', message: 'Invalid upload headers' } }, 400);
        }
        const conflict = { error: { kind: 'conflict', message: 'Terminal changed during upload' } };
        if (machine !== node.hcMachine || address !== (node.hcAddress ?? '')) {
          return c.json(conflict, 409);
        }
        try {
          const bytes = await readBoundedBody(c, MAX_ATTACHMENT_BYTES);
          const current = this.store.getNodeRow(id, nid);
          if (
            current?.hcMachine !== machine ||
            current.hcAddress !== node.hcAddress ||
            current.sessionId !== node.sessionId
          ) {
            return c.json(conflict, 409);
          }
          const saved = await this.missionFiles.saveNodeAttachment(node.hcMachine, name, bytes);
          return c.json({ ok: true, ...saved }, 201);
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json({ error: { kind: 'io', message: 'Failed to save attachment' } }, 500);
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/paste-image`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const nodeRow = this.store.getNodeRow(id, nid);
        if (!nodeRow) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }

        const contentType = (c.req.header('content-type') ?? '').toLowerCase();
        const isJsonBody = contentType.includes('application/json');
        const maxWireBytes = isJsonBody
          ? Math.ceil(MAX_FS_IMAGE_BYTES * 1.4)
          : MAX_FS_IMAGE_BYTES;

        const contentLengthHeader = c.req.header('content-length');
        if (contentLengthHeader) {
          const declaredLen = Number.parseInt(contentLengthHeader, 10);
          if (Number.isFinite(declaredLen) && declaredLen > maxWireBytes) {
            return c.json(
              { error: { kind: 'payload_too_large', message: 'Image exceeds 16 MiB limit' } },
              413,
            );
          }
        }

        let bytes: Uint8Array;
        try {
          const rawBytes = await readBoundedBody(c, maxWireBytes);
          if (isJsonBody) {
            const body = JSON.parse(new TextDecoder('utf-8').decode(rawBytes)) as {
              dataBase64?: unknown;
            } | null;
            if (!body || typeof body.dataBase64 !== 'string' || !body.dataBase64.trim()) {
              return c.json(
                { error: { kind: 'invalid_argument', message: 'Missing dataBase64 image payload' } },
                400,
              );
            }
            bytes = Buffer.from(body.dataBase64.trim(), 'base64');
          } else {
            bytes = rawBytes;
          }
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'invalid_argument',
                message: err instanceof Error ? err.message : 'Invalid image upload body',
              },
            },
            400,
          );
        }

        try {
          const saved = await this.missionFiles.savePastedImage({
            machine: nodeRow.hcMachine,
            bytes,
          });
          return c.json({ ok: true, ...saved });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.get(`${prefix}/missions/:id/git/overview`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const rawCommits = Number.parseInt(c.req.query('commits') ?? '20', 10);
        const commitLimit = Number.isFinite(rawCommits) ? rawCommits : 20;
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          if (resolvedRoot.scope === 'shared') {
            return c.json({
              isGit: false,
              machine: resolvedRoot.machine,
              workspacePath: resolvedRoot.rootPath,
              repoRoot: null,
              branch: null,
              headSha: null,
              upstream: null,
              ahead: 0,
              behind: 0,
              workingFiles: [],
              commits: [],
              branchComparison: null,
              fetchedAt: Date.now(),
            });
          }
          const result = await this.gitChanges.inspectWorkspace({
            machine: resolvedRoot.machine,
            workspacePath: resolvedRoot.rootPath,
            commitLimit,
          });
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), result, {
            'Cache-Control': 'private, no-cache',
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          if (err instanceof GitChangesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 404 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.get(`${prefix}/missions/:id/git/commit`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const sha = (c.req.query('sha') ?? '').trim();
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          if (resolvedRoot.scope === 'shared') {
            return c.json(
              { error: { kind: 'not_git', message: 'Shared space is not a Git repository' } },
              404,
            );
          }
          const result = await this.gitChanges.getCommitDetail({
            machine: resolvedRoot.machine,
            workspacePath: resolvedRoot.rootPath,
            sha,
          });
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), result, {
            'Cache-Control': 'private, max-age=300',
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          if (err instanceof GitChangesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 404 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.get(`${prefix}/missions/:id/git/diff`, async (c) => {
        const id = c.req.param('id');
        const rawScope = (c.req.query('scope') ?? '').trim();
        const rawMode = (c.req.query('mode') ?? 'working').trim();
        const mode: 'working' | 'commit' | 'branch' =
          rawMode === 'commit' ? 'commit' : rawMode === 'branch' ? 'branch' : 'working';
        const relPath = (c.req.query('path') ?? '').trim();
        const sha = (c.req.query('sha') ?? '').trim() || undefined;
        const baseBranch = (c.req.query('base') ?? '').trim() || undefined;
        try {
          const resolvedRoot = this.resolveMissionFileScope(id, rawScope);
          if (resolvedRoot.scope === 'shared') {
            return c.json(
              { error: { kind: 'not_git', message: 'Shared space is not a Git repository' } },
              404,
            );
          }
          const result = await this.gitChanges.getFileDiff({
            machine: resolvedRoot.machine,
            workspacePath: resolvedRoot.rootPath,
            mode,
            path: relPath,
            sha,
            baseBranch,
          });
          return this.jsonResponseWithCompression(c.req.header('accept-encoding'), result, {
            'Cache-Control': mode === 'commit' ? 'private, max-age=300' : 'private, no-cache',
          });
        } catch (err) {
          if (err instanceof MissionFilesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 403 | 404 | 413 | 415 | 500 | 503 | 504,
            );
          }
          if (err instanceof GitChangesError) {
            return c.json(
              { error: { kind: err.kind, message: err.message } },
              err.httpStatus as 400 | 404 | 500 | 503 | 504,
            );
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.get(`${prefix}/missions/:id/nodes/:nid/diff`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const scope = c.req.query('scope') === 'full' ? 'full' : 'last_turn';
        const nodeRow = this.store.getNodeRow(id, nid);
        if (!nodeRow) {
          return c.json({ error: { kind: 'not_found', message: `Node "${nid}" not found` } }, 404);
        }
        try {
          const diff = await this.turnDiff.computeDiff({
            machine: nodeRow.hcMachine,
            workspacePath: nodeRow.effectiveWorkspacePath ?? nodeRow.workspacePath,
            missionId: id,
            nodeId: nid,
            scope,
            lastTurn: nodeRow.lastTurn,
          });
          return c.json(diff);
        } catch (err) {
          if (
            err instanceof HcRpcError &&
            (err.kind === 'unavailable' || err.kind === 'machine_unknown')
          ) {
            return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
          }
          return c.json(
            {
              error: {
                kind: 'io',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            500,
          );
        }
      });

      app.post(`${prefix}/missions/:id/nodes/:nid/diff-comments`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const body = (await c.req.json()) as {
          file: string;
          line?: number;
          snippet?: string;
          comment: string;
          urgent?: boolean;
        };
        const header = body.line
          ? `[Diff Review] ${body.file}:${body.line}`
          : `[Diff Review] ${body.file}`;
        const formatted = body.snippet
          ? `${header} > ${body.snippet}\n批注: ${body.comment}`
          : `${header}\n批注: ${body.comment}`;
        try {
          const receipt = this.delivery.enqueueMessage({
            missionId: id,
            fromNode: 'user:web',
            toNode: nid,
            relation: 'user',
            kind: body.urgent ? 'steer' : 'review',
            urgent: Boolean(body.urgent),
            expectsReply: false,
            content: formatted,
          });
          return c.json(receipt, 202);
        } catch (err) {
          if (err instanceof RateLimitedError) {
            return c.json({ error: { kind: err.kind, message: err.message, hint: err.hint } }, 429);
          }
          if (err instanceof InvalidTargetError) {
            return c.json({ error: { kind: err.kind, message: err.message, hint: err.hint } }, 400);
          }
          return c.json(
            {
              error: {
                kind: 'not_found',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            404,
          );
        }
      });

      app.get(`${prefix}/missions/:id/nodes/:nid/session`, async (c) => {
        const id = c.req.param('id');
        const nid = c.req.param('nid');
        const tail = Number.parseInt(c.req.query('tail') ?? '20', 10) || 20;
        await this.refreshAndSyncNodeSession(id, nid);
        return c.json(this.mirror.readSessionTurns(id, nid, tail));
      });

      app.post(`${prefix}/missions/:id/kanban/cards/:cardId/requirements`, async (c) => {
        const missionId = c.req.param('id');
        const cardId = c.req.param('cardId');
        try {
          const input = operatorInput.parse(await c.req.json());
          if (isSuperAgentRequest(c) && input.action !== 'request') {
            throw new GateError('需要用户确认当前版本', 403);
          }
          const requirement = this.scheduler.review.operate(missionId, cardId, input);
          this.broadcastMissionEvent(missionId, { type: 'kanban.updated', cardId });
          this.scheduler.evaluateAndWakeDispatcher(missionId, 'requirements_changed', {
            force: input.action === 'authorize',
          });
          return c.json({ requirement });
        } catch (err) {
          return gateError(c, err);
        }
      });

      // Kanban endpoints (`GET .../kanban` & `GET .../kanban/cards`)
      const handleKanbanList = (c: import('hono').Context) => {
        const id = c.req.param('id') ?? '';
        const fieldParams = c.req.queries('field') ?? [];
        const fields: Record<string, string> = {};
        for (const item of fieldParams) {
          const eq = item.indexOf('=');
          if (eq > 0) fields[item.slice(0, eq)] = item.slice(eq + 1);
        }
        return c.json({
          schema: this.kanban.getSchema(id),
          cards: this.kanban
            .listCards(id, {
              status: c.req.query('status'),
              assignee: c.req.query('assignee'),
              fields: Object.keys(fields).length > 0 ? fields : undefined,
            })
            .map((card) => ({ ...card, requirement: this.scheduler.review.describe(id, card) })),
        });
      };
      app.get(`${prefix}/missions/:id/kanban`, handleKanbanList);
      app.get(`${prefix}/missions/:id/kanban/cards`, handleKanbanList);

      const parseKanbanCardBody = (
        body: Record<string, unknown>,
        actorNode: string,
        forcedId?: string,
      ) => ({
        id: forcedId ?? (typeof body.id === 'string' && body.id.trim() ? body.id : undefined),
        title: typeof body.title === 'string' && body.title.trim() ? body.title : undefined,
        status: typeof body.status === 'string' && body.status.trim() ? body.status : undefined,
        priority: body.priority as 'P0' | 'P1' | 'P2' | undefined,
        assignee_node:
          body.assignee_node === null || typeof body.assignee_node === 'string'
            ? body.assignee_node
            : undefined,
        complexity:
          body.complexity === null ||
          body.complexity === 'low' ||
          body.complexity === 'medium' ||
          body.complexity === 'high'
            ? (body.complexity as CardComplexity | null)
            : undefined,
        t_machine:
          body.t_machine === null || typeof body.t_machine === 'string'
            ? (body.t_machine as string | null)
            : undefined,
        t_workspace:
          body.t_workspace === null || typeof body.t_workspace === 'string'
            ? (body.t_workspace as string | null)
            : undefined,
        depends_on: Array.isArray(body.depends_on)
          ? (body.depends_on.filter((d) => typeof d === 'string') as string[])
          : undefined,
        acceptance_type:
          body.acceptance_type === 'dispatcher_quick' ||
          body.acceptance_type === 'review_agent' ||
          body.acceptance_type === 'ask_human'
            ? (body.acceptance_type as CardAcceptanceType)
            : undefined,
        acceptance_criteria:
          body.acceptance_criteria === null || typeof body.acceptance_criteria === 'string'
            ? (body.acceptance_criteria as string | null)
            : Array.isArray(body.acceptance_criteria)
              ? (body.acceptance_criteria.filter((x) => typeof x === 'string') as string[])
              : undefined,
        lifecycle:
          body.lifecycle === 'ephemeral' || body.lifecycle === 'normal'
            ? (body.lifecycle as NodeLifecycle)
            : undefined,
        rework_count: typeof body.rework_count === 'number' ? body.rework_count : undefined,
        fields:
          body.fields && typeof body.fields === 'object'
            ? (body.fields as Record<string, unknown>)
            : undefined,
        artifacts: Array.isArray(body.artifacts) ? (body.artifacts as string[]) : undefined,
        expectedVersion: typeof body.version === 'number' ? body.version : undefined,
        actorNode,
      });

      const handleKanbanUpsert = async (c: import('hono').Context) => {
        const id = c.req.param('id') ?? '';
        const body = (await c.req.json()) as Record<string, unknown>;
        try {
          const prevCard = typeof body.id === 'string' ? this.kanban.getCard(id, body.id) : null;
          const card = await this.kanban.upsertCard(id, parseKanbanCardBody(body, 'user:web'));
          this.broadcastMissionEvent(id, { type: 'kanban.updated', card });
          if (card.status === 'done' && prevCard?.status !== 'done') {
            await this.scheduler.handleCardCompleted(id, card, { actorNode: 'user:web' }).catch(() => {});
          } else if (card.status === 'todo') {
            this.scheduler.evaluateAndWakeDispatcher(id, `card_todo:${card.id}`);
          } else {
            this.scheduler.reconcilePendingWakeups(id);
          }
          return c.json({ card });
        } catch (err) {
          if (err instanceof KanbanConflictError) {
            return c.json(
              {
                error: {
                  kind: err.kind,
                  message: err.message,
                  expectedVersion: err.expectedVersion,
                  actualVersion: err.actualVersion,
                },
              },
              409,
            );
          }
          if (err instanceof KanbanCycleError) {
            return c.json(
              { error: { kind: err.kind, message: err.message, cyclePath: err.cyclePath } },
              400,
            );
          }
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      };

      app.post(`${prefix}/missions/:id/kanban/cards`, handleKanbanUpsert);
      app.patch(`${prefix}/missions/:id/kanban/cards`, handleKanbanUpsert);
      app.patch(`${prefix}/missions/:id/kanban/cards/:cardId`, async (c) => {
        const id = c.req.param('id');
        const cardId = c.req.param('cardId');
        const body = (await c.req.json()) as Record<string, unknown>;
        try {
          const prevCard = this.kanban.getCard(id, cardId);
          const card = await this.kanban.upsertCard(
            id,
            parseKanbanCardBody(body, 'user:web', cardId),
          );
          this.broadcastMissionEvent(id, { type: 'kanban.updated', card });
          if (card.status === 'done' && prevCard?.status !== 'done') {
            await this.scheduler.handleCardCompleted(id, card, { actorNode: 'user:web' }).catch(() => {});
          } else if (card.status === 'todo') {
            this.scheduler.evaluateAndWakeDispatcher(id, `card_todo:${card.id}`);
          } else {
            this.scheduler.reconcilePendingWakeups(id);
          }
          return c.json({ card });
        } catch (err) {
          if (err instanceof KanbanConflictError) {
            return c.json({ error: { kind: err.kind, message: err.message } }, 409);
          }
          if (err instanceof KanbanCycleError) {
            return c.json(
              { error: { kind: err.kind, message: err.message, cyclePath: err.cyclePath } },
              400,
            );
          }
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            400,
          );
        }
      });

      app.post(`${prefix}/missions/:id/kanban/cards/:cardId/reject`, async (c) => {
        const id = c.req.param('id');
        const cardId = c.req.param('cardId');
        const body = (await c.req.json().catch(() => ({}))) as {
          feedback?: string;
          revision?: string;
          claimId?: string;
        };
        try {
          if (!body.revision || !body.claimId) throw new GateError('请提供当前需求版本和委派 ID');
          const res = await this.scheduler.handleAcceptanceRejected({
            missionId: id,
            cardId,
            revision: body.revision,
            claimId: body.claimId,
            feedback: body.feedback?.trim() || 'Acceptance check failed; please review and fix.',
            actorNode: 'user:web',
          });
          this.broadcastMissionEvent(id, { type: 'kanban.updated', card: res.card });
          return c.json(res);
        } catch (err) {
          if (err instanceof GateError || err instanceof KanbanConflictError)
            return gateError(c, err);
          return c.json(
            {
              error: {
                kind: 'not_found',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            404,
          );
        }
      });

      app.delete(`${prefix}/missions/:id/kanban/cards/:cardId`, async (c) => {
        const id = c.req.param('id');
        const cardId = c.req.param('cardId');
        const deleted = await this.kanban.deleteCard(id, cardId, 'user:web');
        if (!deleted) {
          return c.json(
            { error: { kind: 'not_found', message: `Card "${cardId}" not found` } },
            404,
          );
        }
        this.scheduler.reconcilePendingWakeups(id);
        this.broadcastMissionEvent(id, { type: 'kanban.deleted', cardId });
        return c.json({ ok: true, deleted: cardId });
      });

      app.patch(`${prefix}/missions/:id/kanban/schema`, async (c) => {
        const id = c.req.param('id');
        const body = (await c.req.json()) as {
          addField?: { name: string; type: 'text' | 'enum'; values?: string[]; default?: string };
          columns?: string[];
          fields?: Array<{
            name: string;
            type: 'text' | 'enum';
            values?: string[];
            default?: string;
          }>;
        };
        const updated = body.addField
          ? this.kanban.addField(id, body.addField, 'user:web')
          : this.kanban.updateSchema(
              id,
              { columns: body.columns, fields: body.fields },
              'user:web',
            );
        this.broadcastMissionEvent(id, { type: 'kanban.schema_updated', schema: updated });
        return c.json({ schema: updated });
      });

      // Shared space endpoints
      app.get(`${prefix}/missions/:id/shared`, (c) => {
        const id = c.req.param('id');
        const subdir = c.req.query('subdir') ?? '';
        try {
          return c.json({ entries: this.sharedSpace.list(id, subdir) });
        } catch (err) {
          const status = err instanceof SharedSpaceError && err.kind === 'not_found' ? 404 : 400;
          return c.json(
            {
              error: {
                kind: err instanceof SharedSpaceError ? err.kind : 'io',
                message: String(err),
              },
            },
            status,
          );
        }
      });

      app.get(`${prefix}/missions/:id/shared/file`, (c) => {
        const id = c.req.param('id');
        const relPath = c.req.query('path') ?? '';
        const offset = c.req.query('offset')
          ? Number.parseInt(c.req.query('offset') as string, 10)
          : undefined;
        const limit = c.req.query('limit')
          ? Number.parseInt(c.req.query('limit') as string, 10)
          : undefined;
        try {
          return c.json(this.sharedSpace.read(id, relPath, { offset, limit }));
        } catch (err) {
          const status = err instanceof SharedSpaceError && err.kind === 'not_found' ? 404 : 400;
          return c.json(
            {
              error: {
                kind: err instanceof SharedSpaceError ? err.kind : 'io',
                message: String(err),
              },
            },
            status,
          );
        }
      });

      app.put(`${prefix}/missions/:id/shared/file`, async (c) => {
        const id = c.req.param('id');
        const body = (await c.req.json()) as {
          path: string;
          content: string;
          mode?: 'overwrite' | 'append' | 'create_only';
          sha256?: string;
        };
        try {
          const res = this.sharedSpace.write(id, body.path, body.content, {
            mode: body.mode,
            sha256: body.sha256,
            actorNode: 'user:web',
          });
          this.broadcastMissionEvent(id, { type: 'shared.updated', path: res.path });
          return c.json(res);
        } catch (err) {
          const status = err instanceof SharedSpaceError && err.kind === 'conflict' ? 409 : 400;
          return c.json(
            {
              error: {
                kind: err instanceof SharedSpaceError ? err.kind : 'io',
                message: String(err),
              },
            },
            status,
          );
        }
      });

      // Messages, Events, Live Attention, Inbox, AGENTS.md
      app.get(`${prefix}/attention`, (c) => {
        const missionId = c.req.query('mission')?.trim() || undefined;
        const includeResolved = c.req.query('all') === 'true';
        const rawLimit = Number.parseInt(c.req.query('limit') ?? '', 10);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
        return c.json({
          items: this.subs.listAllAttention({ missionId, includeResolved, limit }),
        });
      });

      app.post(`${prefix}/messages/:messageId/cancel`, async (c) => {
        const messageId = c.req.param('messageId');
        let missionId = c.req.query('mission')?.trim() || undefined;
        if (!missionId) {
          try {
            const body = (await c.req.json()) as { mission_id?: string };
            if (typeof body.mission_id === 'string' && body.mission_id.trim()) {
              missionId = body.mission_id.trim();
            }
          } catch {
            // Optional body
          }
        }
        const res = this.delivery.cancelMessage(messageId, {
          missionId,
          actorNode: 'user:web',
        });
        if (!res.currentStatus) {
          return c.json(
            {
              error: {
                kind: 'not_found',
                message: `Message "${messageId}" not found`,
              },
            },
            404,
          );
        }
        if (!res.cancelled) {
          return c.json(
            {
              error: {
                kind: 'conflict',
                message: `Message "${messageId}" cannot be cancelled because its status is "${res.currentStatus}"`,
              },
              ...res,
            },
            409,
          );
        }
        return c.json({ ok: true, ...res });
      });

      app.get(`${prefix}/missions/:id/messages`, (c) => {
        const id = c.req.param('id');
        const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
        return c.json({ messages: this.delivery.listMessages(id, limit) });
      });

      app.get(`${prefix}/activity/24h`, (c) => {
        const missionParam = c.req.query('mission')?.trim() || null;
        const liveSpans = Array.from(this.activeWorkingNodes.values());
        return c.json(
          this.store.getActivity24h({
            missionId: missionParam,
            liveSpans,
          }),
        );
      });

      app.get(`${prefix}/missions/:id/events`, (c) => {
        const id = c.req.param('id');
        const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
        return c.json({ events: this.store.listEvents(id, limit) });
      });

      app.get(`${prefix}/missions/:id/inbox`, (c) => {
        const id = c.req.param('id');
        const includeResolved = c.req.query('all') === 'true';
        return c.json({ items: this.subs.listInbox(id, { includeResolved }) });
      });

      app.post(`${prefix}/missions/:id/inbox/read-all`, async (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        let note: string | undefined;
        try {
          const body = (await c.req.json()) as { resolution?: string };
          if (typeof body.resolution === 'string' && body.resolution.trim()) {
            note = body.resolution.trim();
          }
        } catch {
          // Empty body is valid
        }
        const res = this.subs.markAllInboxRead({
          missionId: id,
          actorNode: 'user:web',
          resolutionText: note,
        });
        if (res.updatedCount > 0) {
          this.broadcastMissionEvent(id, { type: 'inbox.updated', updatedCount: res.updatedCount });
        }
        return c.json({ ok: true, updatedCount: res.updatedCount });
      });

      app.post(`${prefix}/missions/:id/inbox/:itemId/resolve`, async (c) => {
        const id = c.req.param('id');
        const itemId = c.req.param('itemId');
        const body = (await c.req.json()) as {
          reply?: string;
          resolution?: string;
          urgent?: boolean;
          deliver?: boolean;
          dismiss?: boolean;
        };
        const deliver = body.dismiss ? false : body.deliver !== false;
        const resolutionText = body.reply ?? body.resolution ?? (deliver ? '' : '已读');
        try {
          const resolved = this.subs.resolveInboxItem({
            missionId: id,
            itemId,
            resolutionText,
            actorNode: 'user:web',
            urgent: body.urgent,
            deliver,
          });
          return c.json(resolved);
        } catch (err) {
          if (err instanceof GateError) return gateError(c, err);
          if (err instanceof InboxDecisionConflict) {
            return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
          }
          return c.json(
            {
              error: {
                kind: 'not_found',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            404,
          );
        }
      });

      app.delete(`${prefix}/missions/:id/inbox/:itemId`, (c) => {
        const id = c.req.param('id');
        const itemId = c.req.param('itemId');
        const res = this.subs.deleteInboxItem({
          missionId: id,
          itemId,
          actorNode: 'user:web',
        });
        if (!res.deleted) {
          return c.json(
            {
              error: {
                kind: 'not_found',
                message: `Inbox item "${itemId}" not found in mission "${id}"`,
              },
            },
            404,
          );
        }
        this.broadcastMissionEvent(id, { type: 'inbox.deleted', itemId });
        return c.json({ ok: true, itemId });
      });

      app.delete(`${prefix}/missions/:id/inbox`, (c) => {
        const id = c.req.param('id');
        if (!this.store.getMissionRow(id)) {
          return c.json(
            { error: { kind: 'not_found', message: `Mission "${id}" not found` } },
            404,
          );
        }
        const rawScope = c.req.query('scope');
        const scope = rawScope === 'all' ? 'all' : 'resolved';
        const res = this.subs.clearInbox({
          missionId: id,
          scope,
          actorNode: 'user:web',
        });
        if (res.deletedCount > 0) {
          this.broadcastMissionEvent(id, {
            type: 'inbox.cleared',
            scope,
            deletedCount: res.deletedCount,
          });
        }
        return c.json({ ok: true, scope, deletedCount: res.deletedCount });
      });

      app.get(`${prefix}/missions/:id/agents-md`, (c) => {
        const id = c.req.param('id');
        return c.json({ content: this.store.readAgentsMd(id) });
      });

      app.put(`${prefix}/missions/:id/agents-md`, async (c) => {
        const id = c.req.param('id');
        const body = (await c.req.json()) as { content: string; broadcast?: boolean };
        const hash = this.store.writeAgentsMd(id, body.content);
        this.store.appendEvent({
          missionId: id,
          actorNode: 'user:web',
          kind: 'agents_md.updated',
          payload: { sha256: hash, broadcast: Boolean(body.broadcast) },
        });
        if (body.broadcast) {
          for (const node of this.store.listNodeRows(id)) {
            if (node.client && node.hcAddress) {
              this.delivery.enqueueMessage({
                missionId: id,
                fromNode: 'system:rules',
                toNode: node.id,
                relation: 'system',
                kind: 'notice',
                expectsReply: false,
                content: `Mission AGENTS.md has been updated:\n\n${body.content}`,
              });
            }
          }
        }
        this.broadcastMissionEvent(id, { type: 'agents_md.updated', sha256: hash });
        return c.json({ ok: true, sha256: hash });
      });
    };

    registerUiRoutes('/api/ui');
    registerUiRoutes('/api');
    this.papers.register(app);

    // 4) Managed Node endpoints (`/api/agent/*`, strictly scoped by MUHO_NODE_TOKEN)
    const getIdentity = (c: import('hono').Context) =>
      c.get('agentIdentity' as never) as { missionId: string; nodeId: string };

    app.post('/api/agent/context', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = await c.req.json().catch(() => null);
      if (body?.delivery !== undefined) {
        if (typeof body.delivery !== 'string' || !/^M-[a-z0-9-]+$/.test(body.delivery)) {
          return c.json({ error: { kind: 'invalid_params', message: 'Invalid delivery ID' } }, 400);
        }
        const delivery = this.delivery.readDelivery(missionId, nodeId, body.delivery);
        if (!delivery) {
          return c.json({ error: { kind: 'not_found', message: 'Delivery unavailable' } }, 404);
        }
        return c.json({ delivery, _state: this.buildNodeStateFooter(missionId, nodeId) });
      }
      const liveTerms = await this.listMissionTerminals(missionId).catch(() => []);
      const snap = this.buildMissionSnapshot(missionId, liveTerms);
      if (!snap) {
        return c.json(
          { error: { kind: 'not_found', message: `Mission "${missionId}" not found` } },
          404,
        );
      }
      const selfNode = snap.nodes.find((n) => n.id === nodeId) ?? null;
      const node = this.store.getNodeRow(missionId, nodeId);
      const personal = node?.ownership === 'managed' && node.client && node.memoryLaunchAt
        ? await this.memory.forNode() : '';
      let notes = '';
      const file = snap.shared.find(entry => entry.path === 'MEMORY.md' && entry.type === 'file');
      if (file && file.size <= 256 * 1024) {
        try {
          notes = redactSecrets(this.sharedSpace.read(missionId, 'MEMORY.md').text).slice(0, 4000);
        } catch {
          // A concurrently moved or unreadable note must not block context.
        }
      }
      return c.json({
        ...(personal ? { personal_memory: personal } : {}),
        ...(notes ? { mission_notes: notes } : {}),
        mission: snap.mission,
        schedulerStatus: snap.schedulerStatus,
        models: this.modelCatalog.listModels(),
        nodes: snap.nodes,
        self: selfNode,
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.get('/api/agent/models', (c) => {
      const { missionId, nodeId } = getIdentity(c);
      return c.json({
        ...this.modelCatalog.readCatalog(),
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.post('/api/agent/models', (c) => {
      const { missionId, nodeId } = getIdentity(c);
      return c.json({
        ...this.modelCatalog.readCatalog(),
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.get('/api/agent/glossary', (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const query = c.req.query('q') ?? undefined;
      const includeGlobal = c.req.query('include_global') !== 'false';
      const limitRaw = c.req.query('limit');
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
      const items = this.glossary.searchForAgent({
        missionId,
        query,
        includeGlobal,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      return c.json({
        mission_id: missionId,
        items,
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.post('/api/agent/glossary/search', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        query?: string;
        include_global?: boolean;
        limit?: number;
      };
      const items = this.glossary.searchForAgent({
        missionId,
        query: body.query,
        includeGlobal: body.include_global !== false,
        limit: body.limit,
      });
      return c.json({
        mission_id: missionId,
        items,
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.post('/api/agent/glossary/get', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as { term?: string };
      if (!body.term?.trim()) {
        return c.json({ error: { kind: 'invalid_params', message: 'term is required' } }, 400);
      }
      const item = this.glossary.getByTerm({ missionId, term: body.term });
      return c.json({
        mission_id: missionId,
        item,
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.post('/api/agent/kanban/return', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      try {
        const result = await this.tasks.returnTask(missionId, nodeId, await c.req.json());
        return c.json({ ...result, _state: this.buildNodeStateFooter(missionId, nodeId) });
      } catch (error) {
        return gateError(c, error);
      }
    });

    app.post('/api/agent/kanban/review', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      try {
        const input = reviewInput.parse(await c.req.json());
        const requirement = this.scheduler.review.submit(missionId, nodeId, input);
        this.broadcastMissionEvent(missionId, { type: 'kanban.updated', cardId: input.id });
        return c.json({ requirement, _state: this.buildNodeStateFooter(missionId, nodeId) });
      } catch (err) {
        return gateError(c, err);
      }
    });

    app.post('/api/agent/kanban/dispatch', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      try {
        const { id, revision, to } = await c.req.json();
        if (!id || !revision || !to || !this.scheduler.dispatch.isDispatcher(missionId, nodeId)) {
          throw new GateError('需要 Dispatcher、卡片、需求版本和目标节点', 403);
        }
        const receipt = this.store.db.transaction(
          () => {
            const claim = this.scheduler.dispatch.claim(
              { missionId, cardId: id, revision, targetNode: to },
              nodeId,
            );
            return this.scheduler.deliverClaim(missionId, id, claim.id);
          },
          { behavior: 'immediate' },
        );
        this.broadcastMissionEvent(missionId, { type: 'kanban.updated', cardId: id });
        return c.json({ ...receipt, _state: this.buildNodeStateFooter(missionId, nodeId) }, 202);
      } catch (err) {
        return gateError(c, err);
      }
    });

    app.post('/api/agent/send', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      if (this.scheduler.dispatch.isDispatcher(missionId, nodeId)) {
        return gateError(
          c,
          new GateError('Dispatcher 请使用 muho kanban dispatch 或带版本的 delegate', 403),
        );
      }
      const body = (await c.req.json()) as {
        to: string;
        content: string;
        urgent?: boolean;
        expects_reply?: boolean;
        kind?: 'task' | 'report' | 'request' | 'review' | 'steer' | 'notice';
      };
      if (
        this.scheduler.getSchedulerConfig(missionId).enabled &&
        (body.kind === 'task' ||
          body.kind === 'steer' ||
          body.urgent ||
          this.store.getNodeRow(missionId, body.to)?.parentId === nodeId)
      ) {
        return gateError(c, new GateError('请通过 Dispatcher 派发已核准的卡片', 403));
      }
      try {
        const receipt = this.delivery.enqueueMessage({
          missionId,
          fromNode: nodeId, // Unforgeable server-side identity
          toNode: body.to,
          content: body.content,
          urgent: body.urgent,
          expectsReply: body.expects_reply,
          kind: body.kind,
        });
        return c.json({ ...receipt, _state: this.buildNodeStateFooter(missionId, nodeId) }, 202);
      } catch (err) {
        if (err instanceof RateLimitedError) {
          return c.json({ error: { kind: err.kind, message: err.message, hint: err.hint } }, 429);
        }
        if (err instanceof InvalidTargetError) {
          return c.json({ error: { kind: err.kind, message: err.message, hint: err.hint } }, 400);
        }
        return c.json(
          {
            error: { kind: 'not_found', message: err instanceof Error ? err.message : String(err) },
          },
          404,
        );
      }
    });

    app.post('/api/agent/ask-human', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const now = Date.now();
      const bucketKey = `${missionId}:${nodeId}`;
      const recent = (this.askHumanBuckets.get(bucketKey) ?? []).filter(
        (ts) => now - ts < ASK_HUMAN_RATE_WINDOW_MS,
      );
      if (recent.length >= ASK_HUMAN_RATE_LIMIT_PER_NODE) {
        this.askHumanBuckets.set(bucketKey, recent);
        return c.json(
          {
            error: {
              kind: 'rate_limited',
              message: `Node "${nodeId}" exceeded ask-human rate limit (${ASK_HUMAN_RATE_LIMIT_PER_NODE}/min)`,
              hint: 'Batch questions into a single ask-human request and wait before retrying.',
            },
          },
          429,
        );
      }
      recent.push(now);
      this.askHumanBuckets.set(bucketKey, recent);
      if (this.askHumanBuckets.size > 1024) {
        for (const [k, list] of this.askHumanBuckets) {
          const kept = list.filter((ts) => now - ts < ASK_HUMAN_RATE_WINDOW_MS);
          if (kept.length === 0) this.askHumanBuckets.delete(k);
          else this.askHumanBuckets.set(k, kept);
        }
      }
      const body = (await c.req.json()) as {
        title: string;
        summary?: string;
        question?: string;
        options?: string[];
      };
      if (!body.title?.trim()) {
        return c.json({ error: { kind: 'invalid_params', message: 'title is required' } }, 400);
      }
      const item = this.subs.createInboxItem({
        missionId,
        nodeId,
        fromAgent: true,
        kind: 'need_human',
        title: body.title,
        summary: body.summary,
        question: body.question,
        options: body.options,
      });
      return c.json({ item, _state: this.buildNodeStateFooter(missionId, nodeId) }, 201);
    });

    app.post('/api/agent/delegate', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as {
        node_id: string;
        card_id?: string;
        revision?: string;
        machine: string;
        workspace: string;
        role: string;
        task?: string;
        client?: HarnessClient;
        tag?: string;
        space?: string;
        worktree?: boolean;
        model?: string;
        effort?: EffortLevel;
        node_role?: NodeRole;
        lifecycle?: NodeLifecycle;
      };

      let claim: Claim | undefined;
      try {
        const requestedRole: NodeRole = body.node_role ?? 'normal';
        if (requestedRole === 'dispatcher') {
          return c.json(
            {
              error: {
                kind: 'forbidden',
                message: 'Delegated child nodes cannot claim node_role="dispatcher"',
              },
            },
            403,
          );
        }

        const delegated = await this.scheduler.withExecutionSlotReservation(
          missionId,
          body.node_id,
          requestedRole,
          async () => {
            const dispatcher = this.scheduler.dispatch.isDispatcher(missionId, nodeId);
            if (
              dispatcher ||
              body.card_id ||
              body.revision ||
              this.scheduler.getSchedulerConfig(missionId).enabled
            ) {
              if (dispatcher && requestedRole === 'review' && !body.task && !body.card_id) {
                body.role = '独立审核，等待 Server 指定审核卡片';
              } else {
                if (!dispatcher || requestedRole !== 'normal' || !body.card_id || !body.revision) {
                  throw new GateError('调度委派须由 Dispatcher 指定 --card 和 --revision', 403);
                }
                claim = this.scheduler.dispatch.claim(
                  {
                    missionId,
                    cardId: body.card_id,
                    revision: body.revision,
                    targetNode: body.node_id,
                  },
                  nodeId,
                  { spawn: { machine: body.machine, workspace: body.workspace } },
                );
                body.role = '看板执行节点，等待 Server 发送已核准的任务';
                body.lifecycle = this.scheduler.review.card(missionId, body.card_id).lifecycle;
              }
            }
            const current = this.store.readMissionYaml(missionId);
            const parentCfg = current.nodes.find((n) => n.id === nodeId);
            if (!parentCfg) {
              throw Object.assign(new Error(`Calling node "${nodeId}" not found`), {
                httpStatus: 401,
                errKind: 'unauthorized',
              });
            }
            if (isForbiddenControlPlanePath(body.workspace, this.muhoHome)) {
              throw Object.assign(
                new Error(
                  'Delegating into Muho control-plane ($MUHO_HOME) or system/SSH directories is forbidden',
                ),
                { httpStatus: 403, errKind: 'forbidden' },
              );
            }
            // Enforce operator-configured per-node spawn_machines permissions
            // (Operator-authorized Kanban card claims already encode approved machine/workspace).
            if (!claim && !isMachineAllowedForNode(parentCfg, body.machine)) {
              throw Object.assign(
                new Error(
                  `Node "${nodeId}" on "${parentCfg.hc.machine}" is not permitted to delegate onto machine "${body.machine}". Ask the Operator to grant machine spawn permission in Node settings.`,
                ),
                { httpStatus: 403, errKind: 'forbidden' },
              );
            }
            if (current.nodes.length >= this.maxNodesPerMission) {
              throw Object.assign(
                new Error(`max_nodes_per_mission (${this.maxNodesPerMission}) reached`),
                { httpStatus: 429, errKind: 'rate_limited' },
              );
            }
            if (computeTreeDepth(current.nodes, nodeId) > this.maxTreeDepth) {
              throw Object.assign(new Error(`max_tree_depth (${this.maxTreeDepth}) exceeded`), {
                httpStatus: 400,
                errKind: 'invalid_params',
              });
            }

            const childNode = NodeConfigSchema.parse({
              id: body.node_id,
              description: body.role,
              parent: nodeId,
              node_role: requestedRole,
              lifecycle: body.lifecycle ?? 'ephemeral',
              hc: {
                machine: body.machine,
                space: body.space ?? missionId,
                tag: body.tag ?? body.node_id,
                address: null,
              },
              workspace: {
                path: body.workspace,
                isolation: body.worktree ? 'git-worktree' : 'none',
              },
              agent: {
                client: body.client ?? 'codex',
                session_id: null,
                role: body.role,
                config:
                  body.model || body.effort
                    ? { model: body.model, effort: body.effort }
                    : undefined,
              },
            });

            this.store.addNodeToMission(missionId, childNode);

            let rec: Awaited<ReturnType<typeof reconcileMission>>;
            try {
              const herdrSpaceByName = await this.getHerdrSpaceMap();
              rec = await reconcileMission({
                missionId,
                desiredNodes: this.store.readMissionYaml(missionId).nodes,
                idleReleased: this.idleReleasedNodes(missionId),
                hc: this.hc,
                herdrSpaceByName,
                herdrSync: this.activeHerdrSync,
                resolveLaunch: (ctx) => this.buildLaunchForNode(ctx),
              });
            } catch (spawnErr) {
              try {
                this.store.removeNodeFromMission(missionId, childNode.id);
              } catch {
                // best-effort rollback
              }
              const isOffline =
                spawnErr instanceof HcRpcError &&
                (spawnErr.kind === 'unavailable' || spawnErr.kind === 'machine_unknown');
              throw Object.assign(
                new Error(spawnErr instanceof Error ? spawnErr.message : String(spawnErr)),
                {
                  httpStatus: isOffline ? 503 : 502,
                  errKind: isOffline ? 'machine_offline' : 'io',
                },
              );
            }
            const spawnedAction = rec.applied.find((a) => a.nodeId === childNode.id);
            if (!spawnedAction) {
              const planEntry = rec.after.find((e) => e.nodeId === childNode.id);
              try {
                this.store.removeNodeFromMission(missionId, childNode.id);
              } catch {
                // best-effort rollback
              }
              const isOffline = planEntry?.state === 'machine_offline';
              throw Object.assign(
                new Error(
                  planEntry?.detail ??
                    `Failed to launch delegated node "${childNode.id}" on "${childNode.hc.machine}"`,
                ),
                {
                  httpStatus: isOffline ? 503 : 502,
                  errKind: isOffline ? 'machine_offline' : 'io',
                },
              );
            }

            this.subs.registerSubscription({
              missionId,
              parentNode: nodeId,
              childNode: childNode.id,
            });
            const delegatedHarnessVersion =
              childNode.hc.machine === 'local' && childNode.agent
                ? await this.harnessUpdater
                    .getInstalledVersion(childNode.agent.client)
                    .catch(() => null)
                : null;
            this.store.patchNodeRuntime(missionId, childNode.id, {
              address: spawnedAction.hcAddress,
              effectiveWorkspacePath: spawnedAction.effectiveWorkspacePath,
              reconcileState: 'synced',
              hcStatus: requestedRole === 'normal' ? 'working' : 'idle',
              ...(delegatedHarnessVersion ? { harnessVersion: delegatedHarnessVersion } : {}),
            });
            this.terminalAddrToNode.set(spawnedAction.hcAddress, {
              missionId,
              nodeId: childNode.id,
            });
            this.recentNodeLaunchAt.set(`${missionId}:${childNode.id}`, Date.now());
            if (childNode.agent) {
              this.scheduleStartupTrustProbe(
                { kind: 'node', missionId, nodeId: childNode.id },
                spawnedAction.hcAddress,
              );
            }

            let taskReceipt: SendMessageReceipt | undefined;
            if (claim && body.card_id) {
              taskReceipt = this.scheduler.deliverClaim(missionId, body.card_id, claim.id);
            } else if (body.task?.trim()) {
              taskReceipt = this.delivery.enqueueMessage({
                missionId,
                fromNode: nodeId,
                toNode: childNode.id,
                relation: 'parent',
                kind: 'task',
                expectsReply: true,
                content: body.task,
              });
            }

            this.broadcastMissionEvent(missionId, {
              type: 'node.delegated',
              nodeId: childNode.id,
              parent: nodeId,
            });
            return {
              node: this.store.getNodeRow(missionId, childNode.id),
              task: taskReceipt,
              _state: this.buildNodeStateFooter(missionId, nodeId),
            };
          },
        );
        return c.json(delegated, 201);
      } catch (err) {
        if (claim && body.card_id)
          this.scheduler.cancelClaim(
            missionId,
            body.card_id,
            claim.id,
            '派生失败，请核实并重新送审',
          );
        if (err instanceof GateError) return gateError(c, err);
        if (err instanceof SchedulerQuotaError) {
          return c.json(
            {
              error: {
                kind: err.kind,
                message: err.message,
                activeCount: err.activeCount,
                maxConcurrent: err.maxConcurrent,
              },
            },
            429,
          );
        }
        const typedErr = err as { httpStatus?: number; errKind?: string };
        return c.json(
          {
            error: {
              kind: typedErr.errKind ?? 'invalid_params',
              message: err instanceof Error ? err.message : String(err),
            },
          },
          (typedErr.httpStatus as 400 | 429 | 502 | 503 | undefined) ?? 400,
        );
      }
    });

    app.post('/api/agent/spawn-terminal', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      if (
        this.scheduler.getSchedulerConfig(missionId).enabled &&
        this.scheduler.dispatch.isDispatcher(missionId, nodeId)
      ) {
        return gateError(
          c,
          new GateError('Dispatcher 请使用 muho kanban dispatch 或带版本的 delegate', 403),
        );
      }
      const body = (await c.req.json()) as {
        node_id: string;
        machine?: string;
        workspace?: string;
        inherit_workspace?: boolean;
        tag?: string;
        cmd?: string;
        replace?: boolean;
      };

      const parentRow = this.store.getNodeRow(missionId, nodeId);
      if (!parentRow) {
        return c.json(
          { error: { kind: 'unauthorized', message: `Calling node "${nodeId}" not found` } },
          401,
        );
      }
      const machine = body.machine ?? parentRow.hcMachine;
      const inheritWorkspace = body.inherit_workspace ?? !body.workspace;
      const workspacePath =
        body.workspace ?? parentRow.effectiveWorkspacePath ?? parentRow.workspacePath;
      const trimmedCmd = body.cmd?.trim() || undefined;

      if (isForbiddenControlPlanePath(workspacePath, this.muhoHome)) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message:
                'Spawning terminals inside Muho control-plane ($MUHO_HOME) or system/SSH directories is forbidden',
            },
          },
          403,
        );
      }

      try {
        const current = this.store.readMissionYaml(missionId);
        const parentCfg = current.nodes.find((n) => n.id === nodeId);
        if (!parentCfg || !isMachineAllowedForNode(parentCfg, machine)) {
          return c.json(
            {
              error: {
                kind: 'forbidden',
                message: `Node "${nodeId}" on "${parentRow.hcMachine}" is not permitted to spawn terminals on machine "${machine}". Ask the Operator to grant machine spawn permission in Node settings.`,
              },
            },
            403,
          );
        }
        const existingNode = current.nodes.find((n) => n.id === body.node_id);
        if (existingNode) {
          const isDispatcher = parentRow?.nodeRole === 'dispatcher';
          if (
            body.replace &&
            existingNode.agent === null &&
            existingNode.ownership !== 'adopted' &&
            (isAncestorNode(current.nodes, nodeId, existingNode.id) || isDispatcher)
          ) {
            this.store.updateNodeInMission(missionId, existingNode.id, {
              description: trimmedCmd ? `Terminal: ${trimmedCmd}` : existingNode.description,
              hc: {
                machine,
                ...(body.tag ? { tag: body.tag } : {}),
              },
              workspace: {
                path: workspacePath,
                inherit_from: inheritWorkspace ? nodeId : undefined,
              },
              ...(body.cmd !== undefined ? { cmd: trimmedCmd ?? null } : {}),
            });
            const restarted = await this.restartOrResumeNode(missionId, existingNode.id);
            this.store.appendEvent({
              missionId,
              actorNode: nodeId,
              targetNode: existingNode.id,
              kind: 'node.resumed',
              payload: {
                address: restarted.address,
                sessionId: null,
                action: 'restart',
                cmd: trimmedCmd ?? existingNode.cmd ?? null,
              },
            });
            this.broadcastMissionEvent(missionId, {
              type: 'node.resumed',
              nodeId: existingNode.id,
              address: restarted.address,
            });
            return c.json(
              {
                node: this.store.getNodeRow(missionId, existingNode.id),
                replaced: true,
                address: restarted.address,
                _state: this.buildNodeStateFooter(missionId, nodeId),
              },
              200,
            );
          }

          const hint =
            existingNode.agent === null
              ? `Use \`muho terminal restart ${body.node_id}\` to restart it in-place, \`muho spawn-terminal ${body.node_id} --replace ...\` to recreate it, or \`muho terminal rm ${body.node_id}\` to remove it.`
              : `Choose a different node_id (existing node "${body.node_id}" is an Agent node).`;
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: `Node "${body.node_id}" already exists in mission "${missionId}"`,
                hint,
              },
            },
            400,
          );
        }

        if (current.nodes.length >= this.maxNodesPerMission) {
          return c.json(
            {
              error: {
                kind: 'rate_limited',
                message: `max_nodes_per_mission (${this.maxNodesPerMission}) reached`,
              },
            },
            429,
          );
        }
        if (computeTreeDepth(current.nodes, nodeId) > this.maxTreeDepth) {
          return c.json(
            {
              error: {
                kind: 'invalid_params',
                message: `max_tree_depth (${this.maxTreeDepth}) exceeded`,
              },
            },
            400,
          );
        }

        const pureNode = NodeConfigSchema.parse({
          id: body.node_id,
          description: trimmedCmd ? `Terminal: ${trimmedCmd}` : 'Pure terminal node',
          parent: nodeId,
          hc: {
            machine,
            space: parentRow?.hcSpace ?? missionId,
            tag: body.tag ?? body.node_id,
            address: null,
          },
          workspace: {
            path: workspacePath,
            isolation: 'none',
            ...(inheritWorkspace ? { inherit_from: nodeId } : {}),
          },
          agent: null,
          ...(trimmedCmd ? { cmd: trimmedCmd } : {}),
        });

        this.store.addNodeToMission(missionId, pureNode);
        let rec: Awaited<ReturnType<typeof reconcileMission>>;
        try {
          const herdrSpaceByName = await this.getHerdrSpaceMap();
          rec = await reconcileMission({
            missionId,
            desiredNodes: this.store.readMissionYaml(missionId).nodes,
            idleReleased: this.idleReleasedNodes(missionId),
            hc: this.hc,
            effectiveWorkspaces: {
              [nodeId]:
                parentRow?.effectiveWorkspacePath ?? parentRow?.workspacePath ?? workspacePath,
              ...(pureNode.hc.machine === 'local' && !inheritWorkspace
                ? { [pureNode.id]: this.resolveLocalWorkspacePath(workspacePath) }
                : {}),
            },
            herdrSpaceByName,
            herdrSync: this.activeHerdrSync,
            resolveLaunch: (ctx) => this.buildLaunchForNode(ctx),
          });
        } catch (spawnErr) {
          try {
            this.store.removeNodeFromMission(missionId, pureNode.id);
          } catch {
            // best-effort rollback
          }
          const isOffline =
            spawnErr instanceof HcRpcError &&
            (spawnErr.kind === 'unavailable' || spawnErr.kind === 'machine_unknown');
          return c.json(
            {
              error: {
                kind: isOffline ? 'machine_offline' : 'io',
                message: spawnErr instanceof Error ? spawnErr.message : String(spawnErr),
                hint: isOffline
                  ? `Reconnect machine "${machine}" and retry \`muho spawn-terminal\`.`
                  : `Check hc-core connectivity and retry \`muho spawn-terminal\`.`,
              },
            },
            isOffline ? 503 : 502,
          );
        }
        const spawnedAction = rec.applied.find((a) => a.nodeId === pureNode.id);
        if (spawnedAction) {
          this.store.patchNodeRuntime(missionId, pureNode.id, {
            address: spawnedAction.hcAddress,
            effectiveWorkspacePath: spawnedAction.effectiveWorkspacePath,
            reconcileState: 'synced',
          });
          this.terminalAddrToNode.set(spawnedAction.hcAddress, {
            missionId,
            nodeId: pureNode.id,
          });
          this.recentNodeLaunchAt.set(`${missionId}:${pureNode.id}`, Date.now());
        } else {
          const planEntry = rec.after.find((e) => e.nodeId === pureNode.id);
          // Roll back unsynced declaration only when machine wasn't offline (or surface explicit failure)
          this.store.removeNodeFromMission(missionId, pureNode.id);
          const isOffline = planEntry?.state === 'machine_offline';
          return c.json(
            {
              error: {
                kind: isOffline ? 'machine_offline' : 'io',
                message:
                  planEntry?.detail ??
                  `Failed to launch terminal for node "${pureNode.id}" on "${machine}"`,
                hint: isOffline
                  ? `Reconnect machine "${machine}" and retry \`muho spawn-terminal\`.`
                  : `Check hc-core connectivity and retry \`muho spawn-terminal\`.`,
              },
            },
            isOffline ? 503 : 502,
          );
        }

        this.store.appendEvent({
          missionId,
          actorNode: nodeId,
          targetNode: pureNode.id,
          kind: 'node.added',
          payload: {
            machine,
            parent: nodeId,
            agent: null,
            cmd: trimmedCmd ?? null,
            address: spawnedAction?.hcAddress ?? null,
          },
        });
        this.broadcastMissionEvent(missionId, { type: 'node.added', nodeId: pureNode.id });
        return c.json(
          {
            node: this.store.getNodeRow(missionId, pureNode.id),
            _state: this.buildNodeStateFooter(missionId, nodeId),
          },
          201,
        );
      } catch (err) {
        if (err instanceof SchedulerQuotaError) {
          return c.json(
            {
              error: {
                kind: err.kind,
                message: err.message,
                activeCount: err.activeCount,
                maxConcurrent: err.maxConcurrent,
              },
            },
            429,
          );
        }
        return c.json(
          {
            error: {
              kind: 'invalid_params',
              message: err instanceof Error ? err.message : String(err),
            },
          },
          400,
        );
      }
    });

    app.post('/api/agent/kanban/ls', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        status?: string;
        assignee?: string;
        fields?: Record<string, string>;
      };
      return c.json({
        schema: this.kanban.getSchema(missionId),
        cards: this.kanban
          .listCards(missionId, body)
          .map((card) => ({
            ...card,
            requirement: this.scheduler.review.describe(missionId, card),
          })),
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.post('/api/agent/kanban/upsert', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as Record<string, unknown>;
      try {
        const prevCard =
          typeof body.id === 'string' && body.id.trim()
            ? this.kanban.getCard(missionId, body.id.trim())
            : null;
        const card = await this.kanban.upsertCard(missionId, {
          id: typeof body.id === 'string' && body.id.trim() ? body.id : undefined,
          title: typeof body.title === 'string' && body.title.trim() ? body.title : undefined,
          status: typeof body.status === 'string' && body.status.trim() ? body.status : undefined,
          priority: body.priority as 'P0' | 'P1' | 'P2' | undefined,
          assignee_node:
            body.assignee_node === null || typeof body.assignee_node === 'string'
              ? body.assignee_node
              : undefined,
          complexity:
            body.complexity === null ||
            body.complexity === 'low' ||
            body.complexity === 'medium' ||
            body.complexity === 'high'
              ? (body.complexity as CardComplexity | null)
              : undefined,
          t_machine:
            body.t_machine === null || typeof body.t_machine === 'string'
              ? (body.t_machine as string | null)
              : undefined,
          t_workspace:
            body.t_workspace === null || typeof body.t_workspace === 'string'
              ? (body.t_workspace as string | null)
              : undefined,
          depends_on: Array.isArray(body.depends_on)
            ? (body.depends_on.filter((d) => typeof d === 'string') as string[])
            : undefined,
          acceptance_type:
            body.acceptance_type === 'dispatcher_quick' ||
            body.acceptance_type === 'review_agent' ||
            body.acceptance_type === 'ask_human'
              ? (body.acceptance_type as CardAcceptanceType)
              : undefined,
          acceptance_criteria:
            body.acceptance_criteria === null || typeof body.acceptance_criteria === 'string'
              ? (body.acceptance_criteria as string | null)
              : Array.isArray(body.acceptance_criteria)
                ? (body.acceptance_criteria.filter((x) => typeof x === 'string') as string[])
                : undefined,
          lifecycle:
            body.lifecycle === 'ephemeral' || body.lifecycle === 'normal'
              ? (body.lifecycle as NodeLifecycle)
              : undefined,

          fields:
            body.fields && typeof body.fields === 'object'
              ? (body.fields as Record<string, unknown>)
              : undefined,
          artifacts: Array.isArray(body.artifacts) ? (body.artifacts as string[]) : undefined,
          expectedVersion: typeof body.version === 'number' ? body.version : undefined,
          actorNode: nodeId,
        });
        this.broadcastMissionEvent(missionId, { type: 'kanban.updated', card });
        if (card.status === 'done' && prevCard?.status !== 'done') {
          await this.scheduler.handleCardCompleted(missionId, card, { actorNode: nodeId }).catch(() => {});
        } else if (card.status === 'todo') {
          this.scheduler.evaluateAndWakeDispatcher(missionId, `card_todo:${card.id}`, {
            actorNode: nodeId,
          });
        } else {
          this.scheduler.reconcilePendingWakeups(missionId);
        }
        return c.json({ card, _state: this.buildNodeStateFooter(missionId, nodeId) });
      } catch (err) {
        if (err instanceof KanbanConflictError) {
          return c.json({ error: { kind: err.kind, message: err.message } }, 409);
        }
        if (err instanceof KanbanCycleError) {
          return c.json(
            { error: { kind: err.kind, message: err.message, cyclePath: err.cyclePath } },
            400,
          );
        }
        return c.json(
          {
            error: {
              kind: 'invalid_params',
              message: err instanceof Error ? err.message : String(err),
            },
          },
          400,
        );
      }
    });

    app.post('/api/agent/kanban/schema', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        addField?: { name: string; type: 'text' | 'enum'; values?: string[]; default?: string };
      };
      try {
        const boardSchema = body.addField
          ? this.kanban.addField(missionId, body.addField, nodeId)
          : this.kanban.getSchema(missionId);
        if (body.addField) {
          this.broadcastMissionEvent(missionId, {
            type: 'kanban.schema_updated',
            schema: boardSchema,
          });
        }
        return c.json({
          schema: boardSchema,
          _state: this.buildNodeStateFooter(missionId, nodeId),
        });
      } catch (err) {
        if (err instanceof SchedulerQuotaError) {
          return c.json(
            {
              error: {
                kind: err.kind,
                message: err.message,
                activeCount: err.activeCount,
                maxConcurrent: err.maxConcurrent,
              },
            },
            429,
          );
        }
        return c.json(
          {
            error: {
              kind: 'invalid_params',
              message: err instanceof Error ? err.message : String(err),
            },
          },
          400,
        );
      }
    });

    app.post('/api/agent/shared/ls', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as { subdir?: string };
      try {
        return c.json({
          entries: this.sharedSpace.list(missionId, body.subdir ?? ''),
          _state: this.buildNodeStateFooter(missionId, nodeId),
        });
      } catch (err) {
        return c.json(
          {
            error: {
              kind: err instanceof SharedSpaceError ? err.kind : 'io',
              message: String(err),
            },
          },
          400,
        );
      }
    });

    app.post('/api/agent/shared/read', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as { path: string; offset?: number; limit?: number };
      const cleanedRel = (body.path ?? '').trim().replace(/^\/+/, '').replace(/\\/g, '/');
      if (cleanedRel === '.messages' || cleanedRel.startsWith('.messages/')) {
        const msgMatch = /^\.messages\/(M-[a-zA-Z0-9_-]+)\.md$/.exec(cleanedRel);
        const delivered = msgMatch
          ? this.delivery.readDelivery(missionId, nodeId, msgMatch[1])
          : null;
        if (!delivered) {
          return c.json(
            {
              error: {
                kind: 'forbidden',
                message: 'Access to another node’s spilled message file is forbidden',
              },
            },
            403,
          );
        }
      }
      try {
        const res = this.sharedSpace.read(missionId, body.path, {
          offset: body.offset,
          limit: body.limit,
        });
        return c.json({ ...res, _state: this.buildNodeStateFooter(missionId, nodeId) });
      } catch (err) {
        const status = err instanceof SharedSpaceError && err.kind === 'not_found' ? 404 : 400;
        return c.json(
          {
            error: {
              kind: err instanceof SharedSpaceError ? err.kind : 'io',
              message: String(err),
            },
          },
          status,
        );
      }
    });

    app.post('/api/agent/shared/write', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as {
        path: string;
        content: string;
        mode?: 'overwrite' | 'append' | 'create_only';
        sha256?: string;
      };
      const cleanedRel = (body.path ?? '').trim().replace(/^\/+/, '').replace(/\\/g, '/');
      if (
        cleanedRel === '.messages' ||
        cleanedRel.startsWith('.messages/') ||
        cleanedRel === 'kanban' ||
        cleanedRel.startsWith('kanban/')
      ) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message:
                'Direct writes to internal shared/.messages/ or shared/kanban/ paths are forbidden; use `muho send` or `muho kanban upsert` instead.',
            },
          },
          403,
        );
      }
      try {
        const res = this.sharedSpace.write(missionId, body.path, body.content, {
          mode: body.mode,
          sha256: body.sha256,
          actorNode: nodeId,
        });
        this.broadcastMissionEvent(missionId, { type: 'shared.updated', path: res.path });
        return c.json({ ...res, _state: this.buildNodeStateFooter(missionId, nodeId) });
      } catch (err) {
        const status = err instanceof SharedSpaceError && err.kind === 'conflict' ? 409 : 400;
        return c.json(
          {
            error: {
              kind: err instanceof SharedSpaceError ? err.kind : 'io',
              message: String(err),
            },
          },
          status,
        );
      }
    });

    app.post('/api/agent/shared/stage', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as { path: string; dest: string };
      const nodeRow = this.store.getNodeRow(missionId, nodeId);
      if (!nodeRow) {
        return c.json(
          { error: { kind: 'unauthorized', message: `Calling node "${nodeId}" not found` } },
          401,
        );
      }
      const checked = validateAgentStageDestination({
        machine: nodeRow.hcMachine,
        workspaceRoot: nodeRow.effectiveWorkspacePath ?? nodeRow.workspacePath,
        rawDest: body.dest ?? '',
        muhoHome: this.muhoHome,
      });
      if (!checked.ok) {
        return c.json(
          { error: { kind: 'forbidden', message: checked.message } },
          403,
        );
      }
      try {
        const res = await this.sharedSpace.stage({
          missionId,
          relPath: body.path,
          hc: this.hc,
          machine: nodeRow.hcMachine,
          destPath: checked.destPath,
          actorNode: nodeId,
        });
        return c.json({ ...res, _state: this.buildNodeStateFooter(missionId, nodeId) });
      } catch (err) {
        return c.json(
          {
            error: {
              kind: err instanceof SharedSpaceError ? err.kind : 'io',
              message: String(err),
            },
          },
          400,
        );
      }
    });

    app.post('/api/agent/session/read', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as { target: string; tail?: number };
      const tail =
        typeof body.tail === 'number' && Number.isFinite(body.tail)
          ? Math.min(Math.max(Math.trunc(body.tail), 1), 200)
          : 10;
      await this.refreshAndSyncNodeSession(missionId, body.target);
      const res = this.mirror.readSessionTurns(missionId, body.target, tail);
      return c.json({ ...res, _state: this.buildNodeStateFooter(missionId, nodeId) });
    });

    app.post('/api/agent/terminal/read', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json()) as { target: string; lines?: number };
      const targetId = body.target?.trim();
      if (!targetId) {
        return c.json(
          { error: { kind: 'invalid_params', message: 'Missing required target node_id' } },
          400,
        );
      }
      const targetRow = this.store.getNodeRow(missionId, targetId);
      if (!targetRow) {
        return c.json(
          {
            error: {
              kind: 'not_found',
              message: `Node "${targetId}" not found in mission "${missionId}"`,
            },
          },
          404,
        );
      }
      if (!targetRow.hcAddress) {
        return c.json(
          {
            error: {
              kind: 'conflict',
              message: `Node "${targetId}" has no live hc terminal attached`,
            },
          },
          409,
        );
      }
      const lines =
        typeof body.lines === 'number' && Number.isFinite(body.lines)
          ? Math.min(Math.max(Math.trunc(body.lines), 1), 1000)
          : 80;
      try {
        const rawText = await this.hc.terminalRead(targetRow.hcAddress, lines);
        const text = redactSecrets(rawText);
        this.store.appendEvent({
          missionId,
          actorNode: nodeId,
          targetNode: targetId,
          kind: 'terminal.read',
          payload: { address: targetRow.hcAddress, lines },
        });
        return c.json({
          node_id: targetId,
          address: targetRow.hcAddress,
          lines,
          text,
          _state: this.buildNodeStateFooter(missionId, nodeId),
        });
      } catch (err) {
        return c.json(
          { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
          502,
        );
      }
    });

    app.post('/api/agent/terminal/exec', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      if (
        this.scheduler.getSchedulerConfig(missionId).enabled &&
        this.scheduler.dispatch.isDispatcher(missionId, nodeId)
      ) {
        return gateError(
          c,
          new GateError('Dispatcher 请使用 muho kanban dispatch 或带版本的 delegate', 403),
        );
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        target?: string;
        command?: string;
      };
      const targetId = body.target?.trim();
      if (!targetId) {
        return c.json(
          { error: { kind: 'invalid_params', message: 'Missing required target node_id' } },
          400,
        );
      }
      const command = typeof body.command === 'string' ? body.command : '';
      if (!command.trim()) {
        return c.json(
          { error: { kind: 'invalid_params', message: 'Missing required command' } },
          400,
        );
      }
      const targetRow = this.store.getNodeRow(missionId, targetId);
      if (!targetRow) {
        return c.json(
          {
            error: {
              kind: 'not_found',
              message: `Node "${targetId}" not found in mission "${missionId}"`,
            },
          },
          404,
        );
      }
      if (targetRow.client !== null) {
        return c.json(
          {
            error: {
              kind: 'invalid_params',
              message: `Node "${targetId}" is an Agent node (${targetRow.client}); \`muho terminal exec\` only applies to Pure Terminal nodes`,
              hint: `Use \`muho send ${targetId} "<message>"\` to send messages to Agent nodes.`,
            },
          },
          400,
        );
      }
      if (targetRow.reconcileState === 'machine_offline') {
        return c.json(
          {
            error: {
              kind: 'machine_offline',
              message: `Machine "${targetRow.hcMachine}" for terminal "${targetId}" is currently offline`,
            },
          },
          503,
        );
      }
      if (!targetRow.hcAddress) {
        return c.json(
          {
            error: {
              kind: 'conflict',
              message: `Node "${targetId}" has no live hc terminal attached`,
            },
          },
          409,
        );
      }
      try {
        const liveTerm = await this.hc.terminalGet(targetRow.hcAddress);
        if (liveTerm.state !== 'live') {
          return c.json(
            {
              error: {
                kind: 'conflict',
                message: `Terminal "${targetId}" (${targetRow.hcAddress}) is not live (state=${liveTerm.state})`,
              },
            },
            409,
          );
        }
        await this.hc.terminalSend({
          terminal: targetRow.hcAddress,
          text: command,
        });
        const normalized = command.replace(/\s+/g, ' ').trim();
        const preview =
          normalized.length <= 140 ? normalized : `${normalized.slice(0, 139).trimEnd()}…`;
        this.store.appendEvent({
          missionId,
          actorNode: nodeId,
          targetNode: targetId,
          kind: 'terminal.exec',
          payload: {
            address: targetRow.hcAddress,
            preview,
            bytes: Buffer.byteLength(command, 'utf8'),
          },
        });
        return c.json({
          ok: true,
          node_id: targetId,
          address: targetRow.hcAddress,
          preview,
          _state: this.buildNodeStateFooter(missionId, nodeId),
        });
      } catch (err) {
        if (
          err instanceof HcRpcError &&
          (err.kind === 'unavailable' || err.kind === 'machine_unknown')
        ) {
          return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
        }
        return c.json(
          { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
          502,
        );
      }
    });

    app.post('/api/agent/terminal/restart', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      if (
        this.scheduler.getSchedulerConfig(missionId).enabled &&
        this.scheduler.dispatch.isDispatcher(missionId, nodeId)
      ) {
        return gateError(
          c,
          new GateError('Dispatcher 请使用 muho kanban dispatch 或带版本的 delegate', 403),
        );
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        target?: string;
        cmd?: string;
        workspace?: string;
      };
      const targetId = body.target?.trim();
      if (!targetId) {
        return c.json(
          { error: { kind: 'invalid_params', message: 'Missing required target node_id' } },
          400,
        );
      }
      const targetRow = this.store.getNodeRow(missionId, targetId);
      if (!targetRow) {
        return c.json(
          {
            error: {
              kind: 'not_found',
              message: `Node "${targetId}" not found in mission "${missionId}"`,
            },
          },
          404,
        );
      }
      if (targetRow.client !== null) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: `Node "${targetId}" is an Agent node (${targetRow.client}); \`muho terminal restart\` only applies to Pure Terminal nodes`,
            },
          },
          403,
        );
      }
      const callerRow = this.store.getNodeRow(missionId, nodeId);
      const isDispatcher = callerRow?.nodeRole === 'dispatcher';
      const missionNodes = this.store.listNodeRows(missionId);
      if (!isAncestorNode(missionNodes, nodeId, targetId) && !isDispatcher) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: `Node "${nodeId}" may only restart its child or descendant Pure Terminal nodes`,
            },
          },
          403,
        );
      }
      if (targetRow.ownership === 'adopted') {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: `Node "${targetId}" is an adopted external terminal and cannot be restarted by a managed node`,
              hint: 'Ask the user via `muho ask-human` or restart it from the Web Workbench.',
            },
          },
          403,
        );
      }

      try {
        if (body.cmd !== undefined || body.workspace !== undefined) {
          const trimmedCmd = body.cmd?.trim();
          this.store.updateNodeInMission(missionId, targetId, {
            ...(body.cmd !== undefined
              ? {
                  cmd: trimmedCmd || null,
                  description: trimmedCmd ? `Terminal: ${trimmedCmd}` : 'Pure terminal node',
                }
              : {}),
            ...(body.workspace?.trim() ? { workspace: { path: body.workspace.trim() } } : {}),
          });
        }
        const res = await this.restartOrResumeNode(missionId, targetId);
        const updatedYaml = this.store.readMissionYaml(missionId);
        const updatedNodeCfg = updatedYaml.nodes.find((n) => n.id === targetId);
        this.store.appendEvent({
          missionId,
          actorNode: nodeId,
          targetNode: targetId,
          kind: 'node.resumed',
          payload: {
            address: res.address,
            sessionId: null,
            action: 'restart',
            cmd: updatedNodeCfg?.cmd ?? null,
          },
        });
        this.broadcastMissionEvent(missionId, {
          type: 'node.resumed',
          nodeId: targetId,
          address: res.address,
        });
        return c.json({
          ok: true,
          node_id: targetId,
          address: res.address,
          cmd: updatedNodeCfg?.cmd ?? null,
          action: 'restart',
          _state: this.buildNodeStateFooter(missionId, nodeId),
        });
      } catch (err) {
        if (
          err instanceof HcRpcError &&
          (err.kind === 'unavailable' || err.kind === 'machine_unknown')
        ) {
          return c.json({ error: { kind: 'machine_offline', message: err.message } }, 503);
        }
        return c.json(
          { error: { kind: 'io', message: err instanceof Error ? err.message : String(err) } },
          500,
        );
      }
    });

    app.post('/api/agent/terminal/rm', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        target?: string;
        kill_terminal?: boolean;
      };
      const targetId = body.target?.trim();
      if (!targetId) {
        return c.json(
          { error: { kind: 'invalid_params', message: 'Missing required target node_id' } },
          400,
        );
      }
      const targetRow = this.store.getNodeRow(missionId, targetId);
      if (!targetRow) {
        return c.json(
          {
            error: {
              kind: 'not_found',
              message: `Node "${targetId}" not found in mission "${missionId}"`,
            },
          },
          404,
        );
      }
      if (targetRow.client !== null) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: `Node "${targetId}" is an Agent node (${targetRow.client}); use \`muho node archive ${targetId}\` for finished Agent sessions`,
            },
          },
          403,
        );
      }
      const callerRow = this.store.getNodeRow(missionId, nodeId);
      const isDispatcher = callerRow?.nodeRole === 'dispatcher';
      const missionNodes = this.store.listNodeRows(missionId);
      if (!isAncestorNode(missionNodes, nodeId, targetId) && !isDispatcher) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: `Node "${nodeId}" may only remove its child or descendant Pure Terminal nodes`,
            },
          },
          403,
        );
      }

      try {
        await this.archives.removeActiveNode(missionId, targetId, 'deleted');
      } catch (err) {
        return c.json(
          {
            error: {
              kind: 'invalid_params',
              message: err instanceof Error ? err.message : String(err),
            },
          },
          400,
        );
      }

      const killTerminal = targetRow.ownership !== 'adopted' && body.kill_terminal !== false;
      if (targetRow.hcAddress) {
        if (killTerminal) {
          await this.killAndCleanManagedTerminal(targetRow.hcAddress);
          if (this.syncHerdrApp) {
            await this.herdrSync
              .removeTerminalFromHerdrSpace({
                machine: targetRow.hcMachine,
                address: targetRow.hcAddress,
              })
              .catch(() => {});
          }
        } else {
          await stripMuhoLabels(this.hc, targetRow.hcAddress).catch(() => {});
        }
        this.cancelStartupTrustProbe(targetRow.hcAddress);
        this.terminalAddrToNode.delete(targetRow.hcAddress);
      }

      this.subs.autoResolveNodeStateItems({
        missionId,
        nodeId: targetId,
        reason: 'Auto-resolved: terminal node removed',
        includeNeedHuman: true,
      });
      this.store.appendEvent({
        missionId,
        actorNode: nodeId,
        targetNode: targetId,
        kind: 'node.removed',
        payload: { killTerminal, agent: null },
      });
      this.broadcastMissionEvent(missionId, { type: 'node.removed', nodeId: targetId });
      return c.json({
        ok: true,
        removed: targetId,
        kill_terminal: killTerminal,
        _state: this.buildNodeStateFooter(missionId, nodeId),
      });
    });

    app.post('/api/agent/node/archive', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        target_node_id?: string;
        title?: string;
        summary?: string;
        tags?: string[];
        drop_worktree?: boolean;
      };
      const targetId = body.target_node_id?.trim() || nodeId;
      const targetRow = this.store.getNodeRow(missionId, targetId);
      if (!targetRow) {
        return c.json(
          { error: { kind: 'not_found', message: `Node "${targetId}" not found` } },
          404,
        );
      }
      // Security: a managed node can only archive itself or nodes in its subtree (or any node if it is dispatcher)
      const callerRow = this.store.getNodeRow(missionId, nodeId);
      const isDispatcher = callerRow?.nodeRole === 'dispatcher';
      const missionNodes = this.store.listNodeRows(missionId);
      if (targetId !== nodeId && !isAncestorNode(missionNodes, nodeId, targetId) && !isDispatcher) {
        return c.json(
          {
            error: {
              kind: 'forbidden',
              message: `Node "${nodeId}" may only archive itself or its child/descendant nodes`,
            },
          },
          403,
        );
      }
      try {
        const archive = await this.archives.archiveNode({
          missionId,
          nodeId: targetId,
          title: body.title,
          summary: body.summary,
          tags: body.tags,
          dropWorktree: body.drop_worktree,
          actorNode: nodeId,
        });
        if (targetRow.hcAddress) {
          this.cancelStartupTrustProbe(targetRow.hcAddress);
          this.terminalAddrToNode.delete(targetRow.hcAddress);
        }
        this.store.rotateNodeTokenGeneration(missionId, targetId);
        this.auth.revokeNodeTokens(missionId, targetId);
        this.subs.autoResolveNodeStateItems({
          missionId,
          nodeId: targetId,
          reason: 'Auto-resolved: node archived',
          includeNeedHuman: true,
        });
        this.broadcastMissionEvent(missionId, {
          type: 'node.archived',
          nodeId: targetId,
          archiveId: archive.archive_id,
        });
        return c.json(
          { ok: true, archive, _state: this.buildNodeStateFooter(missionId, nodeId) },
          201,
        );
      } catch (err) {
        if (err instanceof SessionConflict) {
          return c.json({ error: { kind: 'conflict', message: err.message } }, 409);
        }
        const msg = err instanceof Error ? err.message : String(err);
        return c.json(
          {
            error: {
              kind: 'invalid_params',
              message: msg,
              ...(targetRow.client === null
                ? {
                    hint: `Pure Terminal nodes cannot be archived. Use \`muho terminal restart ${targetId}\` to restart or \`muho terminal rm ${targetId}\` to remove it.`,
                  }
                : {}),
            },
          },
          400,
        );
      }
    });

    app.post('/api/agent/hook/:hookKind', async (c) => {
      const { missionId, nodeId } = getIdentity(c);
      const hookKind = c.req.param('hookKind');
      const rawBody = await c.req.text().catch(() => '');
      let body: Record<string, unknown> = {};
      if (rawBody.trim().length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          return c.json(
            { error: { kind: 'invalid_params', message: 'Malformed JSON hook payload' } },
            400,
          );
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return c.json(
            { error: { kind: 'invalid_params', message: 'Hook payload must be a JSON object' } },
            400,
          );
        }
        body = parsed as Record<string, unknown>;
      }
      const nodeRow = this.store.getNodeRow(missionId, nodeId);
      const isAgyPayload =
        nodeRow?.client === 'agy' ||
        typeof body.conversationId === 'string' ||
        typeof body.hookEventName === 'string' ||
        (body.toolCall !== undefined && typeof body.toolCall === 'object');

      if (hookKind === 'session-start') {
        const launchId = c.req.header('X-Muho-Launch-Id') ?? null;
        if (!nodeRow || !nodeRow.client) return c.json({});
        const sender = c.req.header('X-Muho-Hook-Client');
        if (sender && sender !== nodeRow.client) return c.json({});
        try {
          if (!await this.bindings.observe(nodeRow, launchId, body)) return c.json({});
        } catch (err) {
          if (err instanceof SessionConflict) return c.json({});
          if (err instanceof InvalidTranscript) {
            return c.json({ error: { kind: 'forbidden', message: err.message } }, 403);
          }
          throw err;
        }

        const parsedRole = (() => {
          if (!nodeRow?.configJson) return null;
          try {
            return (JSON.parse(nodeRow.configJson) as { role?: string }).role ?? null;
          } catch {
            return null;
          }
        })();
        const devInstructions = nodeRow
          ? this.buildDeveloperInstructions(missionId, {
              id: nodeRow.id,
              parent: nodeRow.parentId,
              role: parsedRole,
            })
          : '';

        if (isAgyPayload) {
          if (devInstructions && body.source !== 'resume') {
            return c.json({
              injectSteps: [{ systemMessage: { systemMessage: devInstructions } }],
            });
          }
          return c.json({});
        }
        if (nodeRow?.client === 'kimi' && devInstructions) {
          return c.json({
            hookSpecificOutput: {
              hookEventName: 'SessionStart',
              additionalContext: devInstructions,
            },
          });
        }
        // Codex / Claude / Kimi hook output schemas set `additionalProperties: false`;
        // return an empty object `{}` rather than `{ ok: true }`.
        return c.json({});
      }

      if (hookKind === 'pre-tool-use') {
        const decision = evaluatePreToolUsePayload(body, {
          protectedHomes: [this.muhoHome],
          fallbackCwd: nodeRow?.effectiveWorkspacePath ?? nodeRow?.workspacePath ?? undefined,
        });
        const blockReason = [decision.reason, decision.suggestion].filter(Boolean).join(' ');
        if (isAgyPayload) {
          if (decision.allowed) {
            return c.json({ decision: 'allow' });
          }
          return c.json({
            decision: 'deny',
            reason: blockReason,
          });
        }
        if (decision.allowed) {
          // Codex `pre-tool-use.command.output` sets `additionalProperties: false`; `{}` is a valid allow/no-op.
          return c.json({}, 200);
        }
        return c.json(
          {
            decision: 'block',
            reason: blockReason,
            error: {
              kind: 'forbidden',
              message: blockReason || 'Command blocked by Muho PreToolUse guard.',
              ...(decision.suggestion ? { hint: decision.suggestion } : {}),
            },
          },
          403,
        );
      }

      if (isAgyPayload) {
        return c.json({});
      }
      return c.json({});
    });

    // Always support `/?bootstrap=<code>` login redirect (even when webDistDir is omitted)
    app.get('/', (c, next) => {
      const bootCode = c.req.query('bootstrap');
      if (bootCode) {
        if (!this.auth.consumeBootstrapCode(bootCode)) {
          return c.json(
            { error: { kind: 'unauthorized', message: 'Invalid or used bootstrap code' } },
            401,
          );
        }
        c.header('Set-Cookie', issueBootstrapCookieHeader(c));
        return c.redirect('/');
      }
      if (this.webDistDir) return next();
      return c.text('Muho Central Daemon is running. Build apps/web with `bun run build:web`.');
    });

    // Optional static Web Workbench serving (when `webDistDir` exists)
    if (this.webDistDir) {
      const distRoot = resolve(this.webDistDir);
      const gzipCache = new Map<string, { mtimeMs: number; gz: Uint8Array }>();
      const compressibleExts = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json']);
      const staticAssetExts = new Set([
        '.js',
        '.mjs',
        '.cjs',
        '.css',
        '.map',
        '.svg',
        '.png',
        '.jpg',
        '.jpeg',
        '.gif',
        '.webp',
        '.ico',
        '.woff',
        '.woff2',
        '.ttf',
        '.otf',
        '.json',
        '.wasm',
      ]);
      app.get('*', (c) => {
        if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/ws/')) {
          return c.json({ error: { kind: 'not_found', message: 'Endpoint not found' } }, 404);
        }
        const rel = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
        const candidate = resolve(distRoot, rel);
        const insideDist = candidate === distRoot || candidate.startsWith(`${distRoot}${sep}`);
        const candidateExists =
          insideDist && existsSync(candidate) && statSync(candidate).isFile();
        const isHashedAsset = c.req.path.startsWith('/assets/');
        const reqExt = extname(c.req.path).toLowerCase();
        // Never serve SPA `index.html` fallback for missing hashed chunks or static assets,
        // otherwise browsers/WKWebView throw "'text/html' is not a valid JavaScript MIME type".
        if (!candidateExists && (isHashedAsset || staticAssetExts.has(reqExt))) {
          return new Response('Not Found', {
            status: 404,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          });
        }
        const filePath = candidateExists ? candidate : join(distRoot, 'index.html');
        if (!existsSync(filePath)) {
          return c.text('Web Workbench not built. Run `bun run build:web`.', 404);
        }
        const ext = extname(filePath);
        const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
        const headers: Record<string, string> = {
          'Content-Type': mime,
          'Cache-Control': isHashedAsset
            ? 'public, max-age=31536000, immutable'
            : 'no-store, no-cache, must-revalidate',
        };
        const acceptEncoding = c.req.header('accept-encoding') ?? '';
        if (compressibleExts.has(ext) && /\bgzip\b/i.test(acceptEncoding)) {
          const mtimeMs = statSync(filePath).mtimeMs;
          const cached = gzipCache.get(filePath);
          let gz: Uint8Array;
          if (cached && cached.mtimeMs === mtimeMs) {
            gz = cached.gz;
          } else {
            gz = Bun.gzipSync(readFileSync(filePath));
            if (gzipCache.size >= 64) {
              const oldest = gzipCache.keys().next().value;
              if (oldest) gzipCache.delete(oldest);
            }
            gzipCache.set(filePath, { mtimeMs, gz });
          }
          headers['Content-Encoding'] = 'gzip';
          headers.Vary = 'Accept-Encoding';
          return new Response(new Uint8Array(gz), { headers });
        }
        return new Response(readFileSync(filePath), { headers });
      });
    }

    return app;
  }

  private maybeNotifyNodeTransition(input: {
    missionId: string;
    nodeId: string;
    previousStatus: string | null;
    nextStatus: string | null;
    previousState: 'live' | 'finished';
    nextState: 'live' | 'finished';
    statusMsg: string | null;
  }): void {
    const missionName = this.store.getMissionRow(input.missionId)?.name ?? input.missionId;
    const nodeLabel =
      this.store.getNodeRow(input.missionId, input.nodeId)?.name?.trim() || input.nodeId;
    const subtitle = `${missionName} / ${nodeLabel}`;

    // 1. Task / turn completion: working -> done|idle, or live -> finished
    const finishedTurn =
      input.previousStatus === 'working' &&
      (input.nextStatus === 'done' || input.nextStatus === 'idle');
    const processFinished = input.previousState === 'live' && input.nextState === 'finished';

    if (finishedTurn || processFinished) {
      const body =
        input.statusMsg?.trim() ||
        (processFinished
          ? `节点 ${input.nodeId} 运行已结束`
          : `节点 ${input.nodeId} 已完成当前任务`);
      void this.notifications
        .notify({
          type: 'node_completed',
          title: 'Muho · 任务完成',
          subtitle,
          body,
          missionId: input.missionId,
          missionName,
          nodeId: input.nodeId,
          dedupeKey: `node_completed:${input.missionId}:${input.nodeId}`,
        })
        .catch(() => {});
      return;
    }

    // 2. Node entered error state (`node_blocked` notifications are now emitted post-debounce via `this.subs`)
    if (input.previousStatus !== 'error' && input.nextStatus === 'error') {
      void this.notifications
        .notify({
          type: 'node_error',
          title: 'Muho · 节点异常',
          subtitle,
          body: input.statusMsg?.trim() || `节点 ${input.nodeId} 执行出现错误，请检查终端`,
          missionId: input.missionId,
          missionName,
          nodeId: input.nodeId,
          dedupeKey: `node_error:${input.missionId}:${input.nodeId}`,
        })
        .catch(() => {});
    }
  }

  private maybeNotifyOperatorTransition(
    operatorId: string,
    title: string,
    previousStatus: string | null,
    nextStatus: string | null,
    statusMsg: string | null,
  ): void {
    if (previousStatus === 'working' && (nextStatus === 'done' || nextStatus === 'idle')) {
      void this.notifications
        .notify({
          type: 'operator_completed',
          title: 'Muho · 总控台完成',
          subtitle: `总控台 / ${title || operatorId}`,
          body: statusMsg?.trim() || '总控台 Agent 已完成当前回合',
          nodeId: operatorId,
          dedupeKey: `operator_completed:${operatorId}`,
        })
        .catch(() => {});
    }
  }

  private async startHcEventBridge(): Promise<void> {
    try {
      const sub = await this.hc.eventsSubscribe({ labels: { 'muho.managed': '1' } });
      this.hcEventSub = sub;
      for (const t of sub.initialTerminals) {
        this.applyTerminalSnapshot(t);
      }
      if (this.syncHerdrApp) {
        void this.backfillManagedTerminalsToHerdr(sub.initialTerminals);
      }
      sub.onEvent((ev) => {
        void this.handleHcEvent(ev);
      });
      sub.onMissed((snap) => {
        for (const t of snap.terminals) {
          this.applyTerminalSnapshot(t);
        }
      });
    } catch {
      // Allow daemon to start even if hc server is temporarily unreachable
    }
  }

  private applyTerminalSnapshot(term: HcTerminal): void {
    if (this.isAddressIntentionallyKilled(term.address)) {
      this.terminalAddrToNode.delete(term.address);
      return;
    }
    if (term.state === 'live' && term.turn === 0 && term.created_ms &&
        Date.now() >= term.created_ms && Date.now() - term.created_ms <= 120_000 &&
        !this.startupProbes.has(term.address)) {
      const operatorId = term.labels['muho.operator_id'];
      const missionId = term.labels['muho.mission'];
      const nodeId = term.labels['muho.node'];
      // A snapshot may recover a launch predating this Server. It must never
      // recreate a cancelled or already submitted probe from the same run.
      if (operatorId && !this.recentOperatorLaunchAt.has(operatorId) &&
          this.store.getOperatorSession(operatorId)?.hcAddress === term.address) {
        this.scheduleStartupTrustProbe({ kind: 'operator', operatorId }, term.address, term.created_ms);
      } else if (missionId && nodeId && !this.recentNodeLaunchAt.has(missionId + ':' + nodeId) &&
          !this.bindings.isChanging(missionId, nodeId) &&
          this.store.getNodeRow(missionId, nodeId)?.hcAddress === term.address) {
        this.scheduleStartupTrustProbe({ kind: 'node', missionId, nodeId }, term.address, term.created_ms);
      }
    }
    if (term.state === 'live' && (isAgyArtifactCandidate(term.status) ||
        (term.turn === 0 && this.startupProbes.has(term.address)))) {
      // Serialize the screen probe with subsequent status events for this terminal.
      void this.handleHcEvent({ type: 'snapshot', terminal: term.address });
      return;
    }
    const addr = term.address;
    const ingressSeq = ++this.hcIngressSeq;
    const prevLock = this.hcEventLocks.get(addr);
    if (!prevLock) {
      if ((this.latestStatusIngressByAddr.get(addr) ?? 0) > ingressSeq) {
        return;
      }
      this.applyTerminalSnapshotUnlocked(term);
      return;
    }
    let release!: () => void;
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prevLock.then(() => nextLock);
    this.hcEventLocks.set(addr, tail);
    void prevLock
      .then(() => {
        if ((this.latestStatusIngressByAddr.get(addr) ?? 0) > ingressSeq) {
          return;
        }
        this.applyTerminalSnapshotUnlocked(term);
      })
      .finally(() => {
        release();
        if (this.hcEventLocks.get(addr) === tail) {
          this.hcEventLocks.delete(addr);
        }
      });
  }

  private applyTerminalSnapshotUnlocked(term: HcTerminal): void {
    if (this.isAddressIntentionallyKilled(term.address)) {
      this.terminalAddrToNode.delete(term.address);
      return;
    }
    const operatorId = term.labels['muho.operator_id'];
    if (operatorId) {
      const prevOp = this.store.getOperatorSession(operatorId);
      if (prevOp?.pauseId || (prevOp?.hcAddress && prevOp.hcAddress !== term.address) || (term.state !== 'live' && !prevOp?.hcAddress)) return;
      this.terminalAddrToOperator.set(term.address, operatorId);
      if (prevOp) {
        const opShellFallback =
          prevOp.client !== 'terminal' &&
          isAgentTerminalFallenBackToShell(term, {
            recentLaunchAtMs: this.recentOperatorLaunchAt.get(operatorId),
          });
        const nextStatus =
          term.state === 'live' && !opShellFallback ? (term.status?.state ?? 'idle') : 'stopped';
        if (term.state === 'live' && !opShellFallback && term.status !== null) {
          this.recoveryCircuitState.delete(`op:${operatorId}`);
        }
        if (prevOp.hcAddress !== term.address || prevOp.hcStatus !== nextStatus) {
          this.store.updateOperatorSession(operatorId, {
            hcAddress: term.address,
            hcStatus: nextStatus,
          });
        }
        this.trackActivityTransition(
          `op:${operatorId}`,
          GLOBAL_ACTIVITY_MISSION_ID,
          prevOp.hcStatus,
          nextStatus,
        );
      }
      return;
    }

    const missionId = term.labels['muho.mission'];
    const nodeId = term.labels['muho.node'];
    if (!missionId || !nodeId) return;

    const prevNode = this.store.getNodeRow(missionId, nodeId);
    if (!prevNode) return;
    // Ignore stale events from a superseded/previous terminal address for this node
    if (prevNode.hcAddress && prevNode.hcAddress !== term.address) {
      this.terminalAddrToNode.delete(term.address);
      return;
    }
    this.terminalAddrToNode.set(term.address, { missionId, nodeId });
    const shellFallback =
      prevNode.client !== null &&
      isAgentTerminalFallenBackToShell(term, {
        recentLaunchAtMs: this.recentNodeLaunchAt.get(`${missionId}:${nodeId}`),
      });
    const nextHcStatus = shellFallback ? null : (term.status?.state ?? null);
    const nextReconcile = term.state === 'live' && !shellFallback ? 'synced' : 'stopped';
    if (term.state === 'live' && !shellFallback && term.status !== null) {
      this.recoveryCircuitState.delete(`node:${missionId}:${nodeId}`);
    }
    // Reconcile stale open Live Attention items during startup/missed-event snapshots
    // even when the stored node runtime state already matches the snapshot.
    if (
      term.state === 'live' &&
      !shellFallback &&
      (nextHcStatus === 'working' || nextHcStatus === 'idle' || nextHcStatus === 'done')
    ) {
      this.subs.autoResolveNodeStateItems({
        missionId,
        nodeId,
        reason: `Auto-resolved on snapshot: node is ${nextHcStatus}`,
        kinds: ['blocked_dialog', 'error'],
      });
    } else if (term.state !== 'live' || shellFallback) {
      this.subs.autoResolveNodeStateItems({
        missionId,
        nodeId,
        reason: shellFallback
          ? 'Auto-resolved on snapshot: agent fell back to shell'
          : 'Auto-resolved on snapshot: terminal is not live',
        kinds: ['blocked_dialog'],
      });
    }
    if (nextReconcile === 'synced' && (nextHcStatus === 'done' || nextHcStatus === 'idle')) {
      this.superagent.reconcileNodeHistory(missionId, nodeId,
        () => this.mirror.readSessionTurns(missionId, nodeId, 100));
      this.superagent.onMissionNodeSettled({
        missionId, nodeId, reason: 'turn_completed', turn: term.turn, statusMsg: term.status?.msg,
      });
    }
    const completionIntent = reduceCompletionIntent(prevNode.completionId ?? null, {
      kind: 'hc_live',
      live: term.state === 'live',
      shellFallback,
      status: nextHcStatus,
    });
    if (
      prevNode.hcStatus === nextHcStatus &&
      prevNode.lastTurn === term.turn &&
      prevNode.reconcileState === nextReconcile &&
      completionIntent.type === 'keep'
    ) {
      return;
    }

    const committed = this.store.patchNodeRuntime(missionId, nodeId, {
      hcStatus: nextHcStatus,
      lastTurn: term.turn,
      reconcileState: nextReconcile,
      completionIntent,
    });
    const statusVersion = this.bumpNodeStatusVersion(missionId, nodeId);
    this.trackActivityTransition(
      `node:${missionId}:${nodeId}`,
      missionId,
      prevNode.hcStatus,
      nextHcStatus,
    );
    this.broadcastMissionEvent(missionId, {
      type: 'node.status',
      nodeId,
      hcAddress: term.address,
      hcStatus: nextHcStatus,
      hcStatusDetail: shellFallback ? null : term.status,
      turn: term.turn,
      completionId: committed?.completionId ?? null,
      seenCompletionId: committed?.seenCompletionId ?? null,
      statusVersion,
      daemonInstanceId: this.daemonInstanceId,
      state: shellFallback ? 'finished' : term.state,
      agentLost: shellFallback || (prevNode.client !== null && term.state !== 'live'),
      agentLostReason: shellFallback
        ? 'shell_fallback'
        : prevNode.client !== null && term.state !== 'live'
          ? 'terminal_finished'
          : null,
    });
    this.maybeNotifyNodeTransition({
      missionId,
      nodeId,
      previousStatus: prevNode.hcStatus,
      nextStatus: nextHcStatus,
      previousState: prevNode.reconcileState === 'stopped' ? 'finished' : 'live',
      nextState: term.state === 'live' && !shellFallback ? 'live' : 'finished',
      statusMsg: shellFallback ? null : (term.status?.msg ?? null),
    });
  }

  private async handleHcEvent(ev: {
    type?: string;
    terminal?: string | HcTerminal;
    data?: Record<string, unknown>;
  }): Promise<void> {
    // Drop high-frequency non-status noise (e.g. Codex 10Hz spinner title updates) that never affect node state
    if (
      ev.type === 'title' ||
      ev.type === 'foreground' ||
      ev.type === 'bell' ||
      ev.type === 'cwd'
    ) {
      return;
    }

    const addr = typeof ev.terminal === 'string' ? ev.terminal : ev.terminal?.address;
    if (!addr) return;

    const ingressSeq = ++this.hcIngressSeq;
    if (ev.type === 'status') {
      const state = (ev.data?.status as HcTerminal['status'])?.state;
      if (state !== 'idle' && state !== 'done') this.idleAgents.delete(addr);
      this.latestStatusIngressByAddr.set(addr, ingressSeq);
    }

    await this.withTerminalLock(addr, () => this.handleHcEventUnlocked(addr, ev, ingressSeq));
  }

  private async withTerminalLock(addr: string, run: () => Promise<void>): Promise<void> {
    const prev = this.hcEventLocks.get(addr) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.hcEventLocks.set(addr, tail);
    await prev;
    try {
      await run();
    } finally {
      release();
      if (this.hcEventLocks.get(addr) === tail) {
        this.hcEventLocks.delete(addr);
      }
    }
  }

  private async handleHcEventUnlocked(
    addr: string,
    ev: {
      type?: string;
      terminal?: string | HcTerminal;
      data?: Record<string, unknown>;
    },
    ingressSeq = ++this.hcIngressSeq,
  ): Promise<void> {
    // Ignore lifecycle/status events from terminals intentionally killed by Muho (restart/delete/stop)
    if (this.isAddressIntentionallyKilled(addr)) {
      this.terminalAddrToNode.delete(addr);
      return;
    }

    // Fast path for non-null `status` events: use payload directly without extra hc.terminalGet RPC round-trip.
    // When status clears to `null`, or reports `blocked` (which may be a startup workspace-trust prompt or Agy artifact hint),
    // fall through to `terminalGet` so shell-fallback exits and auto-confirmable startup prompts are handled accurately.
    const incomingFastStatus =
      ev.type === 'status' && ev.data && 'status' in ev.data
        ? (ev.data.status as HcTerminal['status'])
        : null;
    if (
      ev.type === 'status' && ev.data && 'status' in ev.data && ev.data.status !== null &&
      incomingFastStatus?.state !== 'blocked' &&
      !isAgyArtifactCandidate(incomingFastStatus)
    ) {
      const cachedOperatorId = this.terminalAddrToOperator.get(addr);
      if (cachedOperatorId) {
        const prevOp = this.store.getOperatorSession(cachedOperatorId);
        if (prevOp?.pauseId || (prevOp?.hcAddress && prevOp.hcAddress !== addr)) return;
        const statusObj = (ev.data.status ?? null) as HcTerminal['status'];
        const nextOpStatus = statusObj?.state ?? 'idle';
        this.recoveryCircuitState.delete(`op:${cachedOperatorId}`);
        this.store.updateOperatorSession(cachedOperatorId, {
          hcStatus: nextOpStatus,
        });
        this.trackActivityTransition(
          `op:${cachedOperatorId}`,
          GLOBAL_ACTIVITY_MISSION_ID,
          prevOp?.hcStatus ?? null,
          nextOpStatus,
        );
        if (prevOp && prevOp.client !== 'terminal' && !prevOp.sessionId) {
          void this.captureOperatorSessionId(prevOp).catch(() => {});
        }
        if (cachedOperatorId === SUPERAGENT_OPERATOR_ID) {
          void this.superagent
            .onRuntimeTransition(prevOp?.hcStatus ?? null, nextOpStatus)
            .then((res) => {
              if (!res.suppressNotification) {
                this.maybeNotifyOperatorTransition(
                  cachedOperatorId,
                  'Muho SuperAgent',
                  prevOp?.hcStatus ?? null,
                  nextOpStatus,
                  statusObj?.msg ?? null,
                );
              }
            })
            .catch(() => {});
        } else {
          this.maybeNotifyOperatorTransition(
            cachedOperatorId,
            prevOp?.title ?? cachedOperatorId,
            prevOp?.hcStatus ?? null,
            nextOpStatus,
            statusObj?.msg ?? null,
          );
        }
        return;
      }

      const cached = this.terminalAddrToNode.get(addr);
      if (cached) {
        const prevNode = this.store.getNodeRow(cached.missionId, cached.nodeId);
        if (prevNode && prevNode.hcAddress && prevNode.hcAddress !== addr) {
          this.terminalAddrToNode.delete(addr);
          return;
        }
        if (prevNode) {
          const statusObj = (ev.data.status ?? null) as HcTerminal['status'];
          const nextHcStatus = statusObj?.state ?? null;
          this.recoveryCircuitState.delete(`node:${cached.missionId}:${cached.nodeId}`);
          const completionIntent = reduceCompletionIntent(prevNode.completionId ?? null, {
            kind: 'hc_live',
            live: true,
            shellFallback: false,
            status: nextHcStatus,
          });
          const committed = this.store.patchNodeRuntime(cached.missionId, cached.nodeId, {
            hcStatus: nextHcStatus,
            reconcileState: 'synced',
            completionIntent,
          });
          const statusVersion = this.bumpNodeStatusVersion(cached.missionId, cached.nodeId);
          this.trackActivityTransition(
            `node:${cached.missionId}:${cached.nodeId}`,
            cached.missionId,
            prevNode.hcStatus,
            nextHcStatus,
          );
          this.broadcastMissionEvent(cached.missionId, {
            type: 'node.status',
            nodeId: cached.nodeId,
            hcAddress: addr,
            hcStatus: nextHcStatus,
            hcStatusDetail: statusObj,
            turn: prevNode.lastTurn,
            completionId: committed?.completionId ?? null,
            seenCompletionId: committed?.seenCompletionId ?? null,
            statusVersion,
            daemonInstanceId: this.daemonInstanceId,
            state: 'live',
          });
          this.maybeNotifyNodeTransition({
            missionId: cached.missionId,
            nodeId: cached.nodeId,
            previousStatus: prevNode.hcStatus,
            nextStatus: nextHcStatus,
            previousState: prevNode.reconcileState === 'stopped' ? 'finished' : 'live',
            nextState: 'live',
            statusMsg: statusObj?.msg ?? null,
          });
          if (nextHcStatus === 'idle' || nextHcStatus === 'done') {
            if (prevNode.hcStatus === 'working' || prevNode.hcStatus === 'blocked') {
              this.superagent.onMissionNodeSettled({
                missionId: cached.missionId,
                nodeId: cached.nodeId,
                reason: 'turn_completed',
                turn: prevNode.lastTurn,
                statusMsg: statusObj?.msg,
              });
            }
            void this.delivery.flushTarget(cached.missionId, cached.nodeId);
            this.scheduler.evaluateAndWakeDispatcherIfEnabled(
              cached.missionId,
              `node_${nextHcStatus}`,
              {
                actorNode: cached.nodeId,
              },
            );
          }
          let errorScreenTail: string | null = null;
          if (
            nextHcStatus === 'error' &&
            !RecoveryMonitorService.isTransientNetworkError(statusObj?.msg)
          ) {
            errorScreenTail = await this.hc.terminalRead(addr, 20).catch(() => null);
          }
          const obs = this.recovery.observeNodeTransition({
            missionId: cached.missionId,
            nodeId: cached.nodeId,
            previousStatus: prevNode.hcStatus,
            status: statusObj,
            screenTail: errorScreenTail,
          });
          if (obs.tagged && this.recovery.isWithinWakeWindow()) {
            this.recovery.triggerRecovery(cached.missionId, 'system.wake');
          }
          if (nextHcStatus === 'error') {
            this.superagent.onMissionNodeSettled({
              missionId: cached.missionId,
              nodeId: cached.nodeId,
              reason: 'error',
              turn: prevNode.lastTurn,
              statusMsg: statusObj?.msg ?? null,
            });
          }
          void this.subs
            .handleNodeTransition({
              missionId: cached.missionId,
              nodeId: cached.nodeId,
              state: 'live',
              status: statusObj,
              previousStatus: prevNode.hcStatus,
              previousState: prevNode.reconcileState === 'stopped' ? 'finished' : 'live',
              previousTurn: prevNode.lastTurn,
              currentTurn: prevNode.lastTurn,
            })
            .catch(() => {});
          return;
        }
      }
    }

    // P0-B guard: discard queued snapshot probes that have already been superseded by a newer real status event.
    const isProbe = ev.type === 'snapshot';
    if (isProbe && (this.latestStatusIngressByAddr.get(addr) ?? 0) > ingressSeq) {
      return;
    }
    const incomingStatusState =
      ev.type === 'status' && ev.data && 'status' in ev.data
        ? (((ev.data.status ?? null) as HcTerminal['status'])?.state ?? null)
        : null;

    let term: HcTerminal;
    try {
      term = await projectAgyArtifactStatus(this.hc, await this.hc.terminalGet(addr));
    } catch {
      const cachedOperatorId = this.terminalAddrToOperator.get(addr);
      if (cachedOperatorId) {
        const prevOp = this.store.getOperatorSession(cachedOperatorId);
        this.store.updateOperatorSession(cachedOperatorId, { hcStatus: 'stopped' });
        this.trackActivityTransition(
          `op:${cachedOperatorId}`,
          GLOBAL_ACTIVITY_MISSION_ID,
          prevOp?.hcStatus ?? null,
          'stopped',
        );
      }
      return;
    }
    if (isProbe && (this.latestStatusIngressByAddr.get(addr) ?? 0) > ingressSeq) {
      return;
    }
    const operatorId = term.labels['muho.operator_id'];
    if (operatorId) {
      const prevOp = this.store.getOperatorSession(operatorId);
      if (prevOp?.pauseId || (prevOp?.hcAddress && prevOp.hcAddress !== term.address) || (term.state !== 'live' && !prevOp?.hcAddress)) return;
      this.terminalAddrToOperator.set(term.address, operatorId);
      const opShellFallback =
        prevOp != null &&
        prevOp.client !== 'terminal' &&
        isAgentTerminalFallenBackToShell(term, {
          recentLaunchAtMs: this.recentOperatorLaunchAt.get(operatorId),
        });
      const nextStatus =
        term.state === 'live' && !opShellFallback ? (term.status?.state ?? 'idle') : 'stopped';
      if (
        term.state === 'live' &&
        !opShellFallback &&
        term.turn === 0 &&
        prevOp != null &&
        prevOp.client !== 'terminal' &&
        (term.status === null || term.status.state === 'blocked' || term.status.state === 'idle')
      ) {
        const trustConfirmed = await this.tryAutoConfirmOperatorTrust(operatorId, term);
        if (trustConfirmed || this.trustStopped ||
            this.store.getOperatorSession(operatorId)?.hcAddress !== term.address) return;
      }
      if (term.state === 'live' && !opShellFallback && term.status !== null) {
        this.recoveryCircuitState.delete(`op:${operatorId}`);
      }
      this.store.updateOperatorSession(operatorId, {
        hcAddress: term.address,
        hcStatus: nextStatus,
      });
      this.trackActivityTransition(
        `op:${operatorId}`,
        GLOBAL_ACTIVITY_MISSION_ID,
        prevOp?.hcStatus ?? null,
        nextStatus,
      );
      if (prevOp && prevOp.client !== 'terminal' && !prevOp.sessionId && !opShellFallback) {
        void this.captureOperatorSessionId(prevOp).catch(() => {});
      }
      if (operatorId === SUPERAGENT_OPERATOR_ID) {
        void this.superagent
          .onRuntimeTransition(prevOp?.hcStatus ?? null, nextStatus, term)
          .then((res) => {
            if (!res.suppressNotification) {
              this.maybeNotifyOperatorTransition(
                operatorId,
                'Muho SuperAgent',
                prevOp?.hcStatus ?? null,
                nextStatus,
                term.status?.msg ?? null,
              );
            }
          })
          .catch(() => {});
      } else {
        this.maybeNotifyOperatorTransition(
          operatorId,
          prevOp?.title ?? operatorId,
          prevOp?.hcStatus ?? null,
          nextStatus,
          term.status?.msg ?? null,
        );
      }
      return;
    }

    const missionId = term.labels['muho.mission'];
    const nodeId = term.labels['muho.node'];
    if (!missionId || !nodeId) return;

    const prevNode = this.store.getNodeRow(missionId, nodeId);
    if (!prevNode) return;
    // Ignore stale events from a superseded/previous terminal address for this node
    if (prevNode.hcAddress && prevNode.hcAddress !== term.address) {
      this.terminalAddrToNode.delete(term.address);
      return;
    }
    this.terminalAddrToNode.set(term.address, { missionId, nodeId });
    const prevTurn = prevNode.lastTurn;
    const shellFallback =
      prevNode.client !== null &&
      isAgentTerminalFallenBackToShell(term, {
        recentLaunchAtMs: this.recentNodeLaunchAt.get(`${missionId}:${nodeId}`),
      });
    const nextHcStatus = shellFallback ? null : (term.status?.state ?? null);
    if (
      term.state === 'live' &&
      !shellFallback &&
      term.turn === 0 &&
      prevNode.client !== null &&
      prevNode.ownership !== 'adopted' &&
      (nextHcStatus === 'blocked' || nextHcStatus === null || nextHcStatus === 'idle')
    ) {
      const trustConfirmed = await this.tryAutoConfirmNodeTrust(missionId, nodeId, term);
      if (trustConfirmed || this.trustStopped ||
          this.store.getNodeRow(missionId, nodeId)?.hcAddress !== term.address) return;
    }
    const nextReconcile = term.state === 'live' && !shellFallback ? 'synced' : 'stopped';
    if (term.state === 'live' && !shellFallback && term.status !== null) {
      this.recoveryCircuitState.delete(`node:${missionId}:${nodeId}`);
    }

    // P0-B guard: if a cache-miss `working` event fell through to terminalGet and read a later `done`,
    // preserve the real `working` step before the terminalGet state so completion identity still rotates.
    const observations: CompletionObservation[] = [];
    if (incomingStatusState === 'working' && term.state === 'live' && !shellFallback) {
      observations.push({ kind: 'hc_live', live: true, shellFallback: false, status: 'working' });
    }
    observations.push({
      kind: 'hc_live',
      live: term.state === 'live',
      shellFallback,
      status: nextHcStatus,
    });
    const completionIntent = reduceCompletionBatch(prevNode.completionId ?? null, observations);

    const committed = this.store.patchNodeRuntime(missionId, nodeId, {
      hcStatus: nextHcStatus,
      lastTurn: term.turn,
      reconcileState: nextReconcile,
      completionIntent,
    });
    const statusVersion = this.bumpNodeStatusVersion(missionId, nodeId);
    this.trackActivityTransition(
      `node:${missionId}:${nodeId}`,
      missionId,
      prevNode.hcStatus,
      nextHcStatus,
    );

    this.broadcastMissionEvent(missionId, {
      type: 'node.status',
      nodeId,
      hcAddress: term.address,
      hcStatus: nextHcStatus,
      hcStatusDetail: shellFallback ? null : term.status,
      turn: term.turn,
      completionId: committed?.completionId ?? null,
      seenCompletionId: committed?.seenCompletionId ?? null,
      statusVersion,
      daemonInstanceId: this.daemonInstanceId,
      state: shellFallback ? 'finished' : term.state,
      agentLost: shellFallback || (prevNode.client !== null && term.state !== 'live'),
      agentLostReason: shellFallback
        ? 'shell_fallback'
        : prevNode.client !== null && term.state !== 'live'
          ? 'terminal_finished'
          : null,
    });
    this.maybeNotifyNodeTransition({
      missionId,
      nodeId,
      previousStatus: prevNode.hcStatus,
      nextStatus: nextHcStatus,
      previousState: prevNode.reconcileState === 'stopped' ? 'finished' : 'live',
      nextState: term.state === 'live' && !shellFallback ? 'live' : 'finished',
      statusMsg: shellFallback ? null : (term.status?.msg ?? null),
    });

    // Trigger state-aware delivery flush when target enters idle or done
    if (
      term.state === 'live' &&
      !shellFallback &&
      (nextHcStatus === 'idle' || nextHcStatus === 'done')
    ) {
      void this.delivery.flushTarget(missionId, nodeId);
      this.scheduler.evaluateAndWakeDispatcherIfEnabled(missionId, `node_${nextHcStatus}`, {
        actorNode: nodeId,
      });
    }
    let screenTail: string | null = term.screen ?? null;
    if (
      nextHcStatus === 'error' &&
      !RecoveryMonitorService.isTransientNetworkError(term.status?.msg, screenTail)
    ) {
      screenTail = await this.hc.terminalRead(term.address, 20).catch(() => screenTail);
    }
    const obs = this.recovery.observeNodeTransition({
      missionId,
      nodeId,
      previousStatus: prevNode.hcStatus,
      status: term.status,
      screenTail,
    });
    if (obs.tagged && this.recovery.isWithinWakeWindow()) {
      this.recovery.triggerRecovery(missionId, 'system.wake');
    }

    // Sync session mirror (with active session/rollout refresh) on turn increment
    if (term.turn > prevTurn) {
      void this.refreshAndSyncNodeSession(missionId, nodeId).catch(() => {});
    }

    // ADR-0011 Tier-2 Event Gate: notify SuperAgent only when a tracked delegation settles
    if (term.state === 'finished' || shellFallback) {
      this.superagent.onMissionNodeSettled({
        missionId,
        nodeId,
        reason: 'finished',
        turn: term.turn,
        statusMsg: term.status?.msg ?? null,
      });
    } else if (nextHcStatus === 'error') {
      this.superagent.onMissionNodeSettled({
        missionId,
        nodeId,
        reason: 'error',
        turn: term.turn,
        statusMsg: term.status?.msg ?? null,
      });
    } else if (
      (term.turn > prevTurn || prevNode.hcStatus === 'working' || prevNode.hcStatus === 'blocked') &&
      (nextHcStatus === 'idle' || nextHcStatus === 'done')
    ) {
      this.superagent.onMissionNodeSettled({
        missionId,
        nodeId,
        reason: 'turn_completed',
        turn: term.turn,
        statusMsg: term.status?.msg ?? null,
      });
    }

    void this.subs
      .handleNodeTransition({
        missionId,
        nodeId,
        state: term.state,
        status: term.status,
        previousStatus: prevNode.hcStatus,
        previousState: prevNode.reconcileState === 'stopped' ? 'finished' : 'live',
        previousTurn: prevTurn,
        currentTurn: term.turn,
        // Agy can publish OSC status before the empty composer reaches the PTY.
        // No new status event is guaranteed once the screen is painted.
        recheckBlocked: isAgyArtifactCandidate(term.status)
          ? () => this.handleHcEvent({ type: 'prompt_recheck', terminal: addr })
          : undefined,
      })
      .catch(() => {});
  }

  /**
   * Ensures `$MUHO_HOME/bin/muho` exists and is executable on the local host so
   * every local managed Agent Node and Global Operator terminal can run `muho` directly
   * without searching for source paths.
   *
   * Safety: ALWAYS writes via temp file + atomic `renameSync` so if `$MUHO_HOME/bin/muho`
   * is a symlink (e.g. pointing to `/Applications/Muho.app/Contents/MacOS/muho-daemon`),
   * the symlink target binary is NEVER overwritten.
   */
  ensureLocalCliBin(): string {
    const binDir = join(this.muhoHome, 'bin');
    const binPath = join(binDir, process.platform === 'win32' ? 'muho.cmd' : 'muho');
    try {
      mkdirSync(binDir, { recursive: true });
      const cliEntry = resolve(dirname(import.meta.path), '../../../cli/src/bin.ts');
      const exeBase = basename(process.execPath).toLowerCase();
      const isCompiledMuhoBinary =
        exeBase === 'muho' ||
        exeBase === 'muho.exe' ||
        exeBase === 'muho-daemon' ||
        exeBase === 'muho-daemon.exe' ||
        exeBase.startsWith('muho-daemon-');
      const posixSingleQuote = (val: string) => `'${val.replace(/'/g, "'\\''")}'`;
      const script = process.platform === 'win32'
        ? windowsCliShim(process.execPath, isCompiledMuhoBinary ? undefined : cliEntry)
        : existsSync(cliEntry)
        ? `#!/bin/sh\nexec ${posixSingleQuote(process.execPath)} ${posixSingleQuote(cliEntry)} "$@"\n`
        : isCompiledMuhoBinary
          ? `#!/bin/sh\nexec ${posixSingleQuote(process.execPath)} "$@"\n`
          : buildThinClientScript();
      let existingMatches = false;
      try {
        const st = lstatSync(binPath);
        if (st.isFile() && !st.isSymbolicLink()) {
          existingMatches = readFileSync(binPath, 'utf8') === script;
        }
      } catch {
        existingMatches = false;
      }
      if (!existingMatches) {
        const tmpPath = `${binPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
        try {
          writeFileSync(tmpPath, script, { encoding: 'utf8', mode: 0o755 });
          chmodSync(tmpPath, 0o755);
          renameSync(tmpPath, binPath);
        } catch (err) {
          try {
            rmSync(tmpPath, { force: true });
          } catch {
            // ignore
          }
          throw err;
        }
      }
    } catch {
      // Best-effort local CLI shim provisioning
    }
    return binDir;
  }

  /**
   * ADR-0010 D2: Revokes a per-client token and immediately terminates all live WebSockets
   * authenticated with that token (close code 4001), releasing any held PTY controllers.
   */
  revokeClientTokenAndDisconnect(tokenId: string): boolean {
    const revoked = this.auth.revokeClientToken(tokenId);
    if (!revoked) return false;
    const sockets = this.socketsByTokenId.get(tokenId);
    if (sockets) {
      for (const ws of [...sockets]) {
        try {
          if (ws.data.kind === 'port_tunnel') {
            this.portTunnelSockets.delete(ws);
            ws.data.portTunnel?.forceClose(PORT_TUNNEL_CLOSE_TOKEN_REVOKED, 'token_revoked');
            ws.data.portTunnel = undefined;
            continue;
          }
          if (ws.data.kind === 'node_terminal' || ws.data.kind === 'operator_terminal') {
            ws.data.closed = true;
            const key =
              ws.data.kind === 'operator_terminal'
                ? `operator:${ws.data.operatorId}`
                : `${ws.data.missionId}:${ws.data.nodeId}`;
            if (this.terminalControllers.get(key) === ws) {
              this.terminalControllers.delete(key);
            }
            ws.data.attachStream?.close();
            ws.data.attachStream = undefined;
          }
          ws.close(4001, 'token_revoked');
        } catch {
          // Ignore already closed socket
        }
      }
      this.socketsByTokenId.delete(tokenId);
    }
    return true;
  }

  private registerTokenSocket(ws: ServerWebSocket<WsData>): void {
    const tokenId = ws.data.clientTokenId;
    if (!tokenId) return;
    const set = this.socketsByTokenId.get(tokenId) ?? new Set();
    set.add(ws);
    this.socketsByTokenId.set(tokenId, set);
  }

  private unregisterTokenSocket(ws: ServerWebSocket<WsData>): void {
    const tokenId = ws.data.clientTokenId;
    if (!tokenId) return;
    const set = this.socketsByTokenId.get(tokenId);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) {
      this.socketsByTokenId.delete(tokenId);
    }
  }

  private sweepPtyHeartbeats(): void {
    const now = Date.now();
    const staleThresholdMs = 35_000;
    for (const [key, peers] of this.terminalSocketsByNode) {
      for (const ws of [...peers]) {
        if (ws.data.kind !== 'node_terminal' && ws.data.kind !== 'operator_terminal') continue;
        const lastPong = ws.data.lastPongAt ?? now;
        if (now - lastPong > staleThresholdMs) {
          try {
            if (this.terminalControllers.get(key) === ws) {
              this.terminalControllers.delete(key);
            }
            ws.data.attachStream?.close();
            ws.data.attachStream = undefined;
            ws.close(4000, 'heartbeat_timeout');
          } catch {
            // Ignore
          }
          continue;
        }
        try {
          ws.ping();
        } catch {
          // Ignore
        }
      }
    }
  }

  private async stopMachineTransports(name: string, target: string): Promise<void> {
    this.pendingMachineEnables.delete(name);
    const stops = [this.tunnelManager.stopMachine(name, target)];
    for (const ws of this.portTunnelSockets) {
      if (ws.data.kind !== 'port_tunnel') continue;
      if (ws.data.machine !== name && ws.data.sshTarget !== target) continue;
      const session = ws.data.portTunnel;
      if (session instanceof SshStdioPortTunnelSession) stops.push(session.shutdown());
    }
    for (const node of this.store.listAllNodeRows()) {
      if (node.hcMachine !== name) continue;
      const peers = this.terminalSocketsByNode.get(`${node.missionId}:${node.id}`);
      for (const ws of peers ?? []) {
        if (ws.data.kind !== 'node_terminal') continue;
        ws.data.closed = true;
        ws.data.attachStream?.close();
        ws.data.attachStream = undefined;
        ws.close(1001, 'machine_disabled');
      }
    }
    await Promise.all(stops);
    await closePortControlMaster(target);
  }

  private async restoreMachineTransports(name: string): Promise<void> {
    const nodes = this.store.listAllNodeRows().filter((n) => n.hcMachine === name);
    if (!nodes.length || name === 'local' || this.machines.isDisabled(name)) return;
    await this.tunnelManager.ensureRoute(name).catch(() => {});
    const live = await this.hc.terminalList({ labels: { 'muho.managed': '1' } }).catch(() => []);
    if (this.machines.isDisabled(name)) return;
    for (const node of nodes) {
      if (node.reconcileState !== 'machine_offline') continue;
      if (live.some((t) => t.state === 'live' && t.address === node.hcAddress &&
          t.labels['muho.mission'] === node.missionId && t.labels['muho.node'] === node.id)) {
        this.store.patchNodeRuntime(node.missionId, node.id, { reconcileState: 'synced' });
      }
    }
  }

  async start(portOverride?: number): Promise<DaemonRuntimeInfo> {
    if (this.host === '0.0.0.0' && !this.allowInsecureBind) {
      throw new Error(
        'Refusing to bind Muho Server to 0.0.0.0 without explicit --allow-insecure-bind. Prefer 127.0.0.1 with SSH tunnel or bind your Tailscale/LAN interface IP.',
      );
    }
    if (this.host === '0.0.0.0' && this.allowInsecureBind) {
      console.error(
        '[muho-server] WARNING: Binding to 0.0.0.0 (--allow-insecure-bind). Place behind TLS/reverse proxy or Tailscale firewall.',
      );
    }
    await this.machines.restoreDisabledMachines();
    const requestedPort = portOverride ?? 3721;
    this.ensureLocalCliBin();

    this.server = Bun.serve<WsData>({
      hostname: this.host,
      port: requestedPort,
      maxRequestBodySize: MAX_SERVER_REQUEST_BODY_BYTES,
      fetch: async (req, server) => {
        const peerAddr = server.requestIP(req)?.address;
        if (peerAddr) {
          this.requestPeerIps.set(req, peerAddr);
        }
        const url = new URL(req.url);
        if (url.pathname.startsWith('/ws/')) {
          if (hasRawPathTraversal(req.url)) {
            return new Response('Bad Request: invalid WebSocket path', { status: 400 });
          }
          const origin = req.headers.get('origin');
          // CSWSH protection: strictly require allowed Origin when browser Origin header is sent,
          // and enforce valid Cookie or Local/Client Operator Bearer token
          if (origin && !this.auth.isOriginAllowed(origin, true)) {
            return new Response('Forbidden Origin', { status: 403 });
          }
          const authHeader = req.headers.get('authorization');
          if (authHeader && this.auth.verifyNodeToken(authHeader)) {
            return new Response('Forbidden: Agent node tokens cannot access Operator WebSockets', {
              status: 403,
            });
          }
          const authDetail = this.auth.verifyOperatorOrUiAuthDetail({
            cookieHeader: req.headers.get('cookie'),
            authHeader,
          });
          if (!authDetail) {
            return new Response('Unauthorized', { status: 401 });
          }
          if (authDetail.mode === 'cookie' && !this.auth.isOriginAllowed(origin, true)) {
            return new Response('Forbidden Origin', { status: 403 });
          }
          const clientTokenId = authDetail.tokenId;

          if (url.pathname === '/ws/system/events') {
            const desktopNotifyParam = url.searchParams.get('desktop_notify');
            const desktopNotify = desktopNotifyParam === '1' || desktopNotifyParam === 'true';
            const upgraded = server.upgrade(req, {
              data: { kind: 'system_events', desktopNotify, clientTokenId },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          // ADR-0014 D3/D4: Server-relayed Raw TCP-over-WebSocket port forwarding.
          // Strictly Bearer-only and non-browser (reject Cookie auth, SuperAgent token, & any Origin header) to
          // prevent cross-port CSWSH from browser pages (ADR-0014 P0-1).
          if (url.pathname === '/ws/ports/tunnel') {
            if (origin || authDetail.mode !== 'bearer' || authDetail.role === 'superagent') {
              return new Response(
                JSON.stringify({
                  error: {
                    kind: 'forbidden',
                    message:
                      'Port forwarding WebSocket requires native Operator Bearer authentication without browser Origin',
                  },
                }),
                { status: 403, headers: { 'content-type': 'application/json' } },
              );
            }
            if (this.portTunnelSockets.size >= MAX_GLOBAL_PORT_TUNNELS) {
              return new Response(
                JSON.stringify({
                  error: {
                    kind: 'limit_exceeded',
                    message: `Active port tunnel limit reached (${MAX_GLOBAL_PORT_TUNNELS})`,
                  },
                }),
                { status: 503, headers: { 'content-type': 'application/json' } },
              );
            }
            const tokenKey = clientTokenId ?? 'local';
            let tokenTunnelCount = 0;
            let globalSshTunnelCount = 0;
            let tokenSshTunnelCount = 0;
            for (const s of this.portTunnelSockets) {
              if (s.data.kind !== 'port_tunnel') continue;
              const sTok = s.data.clientTokenId ?? 'local';
              if (sTok === tokenKey) tokenTunnelCount += 1;
              if (s.data.machine !== 'local') {
                globalSshTunnelCount += 1;
                if (sTok === tokenKey) tokenSshTunnelCount += 1;
              }
            }
            if (tokenTunnelCount >= MAX_PORT_TUNNELS_PER_TOKEN) {
              return new Response(
                JSON.stringify({
                  error: {
                    kind: 'limit_exceeded',
                    message: `Per-client port tunnel limit reached (${MAX_PORT_TUNNELS_PER_TOKEN})`,
                  },
                }),
                { status: 503, headers: { 'content-type': 'application/json' } },
              );
            }
            const validated = validatePortTunnelParams(
              url.searchParams,
              this.runtimeInfo?.port ?? null,
            );
            if (!validated.ok) {
              return new Response(
                JSON.stringify({
                  error: { kind: validated.code, message: validated.message },
                }),
                { status: validated.status, headers: { 'content-type': 'application/json' } },
              );
            }
            let sshTarget: string | undefined;
            if (validated.machine !== 'local') {
              if (
                globalSshTunnelCount >= MAX_GLOBAL_SSH_PORT_TUNNELS ||
                tokenSshTunnelCount >= MAX_SSH_PORT_TUNNELS_PER_TOKEN
              ) {
                return new Response(
                  JSON.stringify({
                    error: {
                      kind: 'limit_exceeded',
                      message: `Layer 3 SSH port tunnel limit reached (global ${MAX_GLOBAL_SSH_PORT_TUNNELS}, per-client ${MAX_SSH_PORT_TUNNELS_PER_TOKEN})`,
                    },
                  }),
                  { status: 503, headers: { 'content-type': 'application/json' } },
                );
              }
              const machines = await this.hc.machineList().catch(() => []);
              const found = machines.find((m) => m.name === validated.machine);
              if (!found) {
                return new Response(
                  JSON.stringify({
                    error: {
                      kind: 'machine_not_found',
                      message: `Execution machine "${validated.machine}" not found`,
                    },
                  }),
                  { status: 404, headers: { 'content-type': 'application/json' } },
                );
              }
              if (found.state !== 'connected' || this.machines.isDisabled(validated.machine)) {
                return new Response(
                  JSON.stringify({
                    error: {
                      kind: 'machine_offline',
                      message: `Execution machine "${validated.machine}" is currently ${found.state}`,
                    },
                  }),
                  { status: 503, headers: { 'content-type': 'application/json' } },
                );
              }
              const rawTarget = !found.via ? (found.target ?? found.host ?? null) : null;
              const validTarget = rawTarget ? validateSshTarget(rawTarget) : null;
              if (!validTarget) {
                return new Response(
                  JSON.stringify({
                    error: {
                      kind: 'unsupported_machine_transport',
                      message: `Execution machine "${validated.machine}" does not expose an SSH target (Layer 3 forwarding requires SSH-backed hc machines)`,
                    },
                  }),
                  { status: 400, headers: { 'content-type': 'application/json' } },
                );
              }
              sshTarget = validTarget;
            }
            const upgraded = server.upgrade(req, {
              data: {
                kind: 'port_tunnel',
                machine: validated.machine,
                sshTarget,
                port: validated.port,
                clientTokenId,
              },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          const missionMatch = /^\/ws\/missions\/([^/]+)\/events$/.exec(url.pathname);
          if (missionMatch) {
            const upgraded = server.upgrade(req, {
              data: {
                kind: 'mission_events',
                missionId: decodeURIComponent(missionMatch[1]),
                clientTokenId,
              },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          const termMatch = /^\/ws\/nodes\/([^/]+)\/terminal$/.exec(url.pathname);
          if (termMatch) {
            const nodeId = decodeURIComponent(termMatch[1]);
            const missionId = url.searchParams.get('mission') ?? '';
            const cols = clampWsCols(url.searchParams.get('cols'), 120);
            const rows = clampWsRows(url.searchParams.get('rows'), 40);
            const history = clampWsHistory(url.searchParams.get('history'), 500);
            // Default to observe: true (read-only) so multiple tabs never fight over RESIZE
            const observe = url.searchParams.get('observe') !== 'false';
            const windowId = url.searchParams.get('window_id')?.trim() || null;
            const fg = url.searchParams.get('fg')?.trim() || undefined;
            const bg = url.searchParams.get('bg')?.trim() || undefined;
            const cursor = url.searchParams.get('cursor')?.trim() || undefined;
            const cell = parseDisplayCellQuery(url);
            const display: HcDisplayFacts =
              fg || bg || cursor || cell
                ? {
                    fg: fg ?? this.activeDisplayFacts.fg,
                    bg: bg ?? this.activeDisplayFacts.bg,
                    cursor: cursor ?? this.activeDisplayFacts.cursor,
                    ...(cell || this.activeDisplayFacts.cell
                      ? { cell: cell ?? this.activeDisplayFacts.cell }
                      : {}),
                  }
                : { ...this.activeDisplayFacts };
            const upgraded = server.upgrade(req, {
              data: {
                kind: 'node_terminal',
                missionId,
                nodeId,
                cols,
                rows,
                observe,
                history,
                display,
                clientTokenId,
                windowId,
                lastPongAt: Date.now(),
              },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          if (url.pathname === '/ws/superagent/stream') {
            const upgraded = server.upgrade(req, {
              data: { kind: 'superagent_stream', clientTokenId },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          if (url.pathname === '/ws/superagent/terminal') {
            this.superagent.ensureOperatorRow();
            const cols = clampWsCols(url.searchParams.get('cols'), 120);
            const rows = clampWsRows(url.searchParams.get('rows'), 40);
            const history = clampWsHistory(url.searchParams.get('history'), 500);
            const observe = url.searchParams.get('observe') !== 'false';
            const windowId = url.searchParams.get('window_id')?.trim() || null;
            const fg = url.searchParams.get('fg')?.trim() || undefined;
            const bg = url.searchParams.get('bg')?.trim() || undefined;
            const cursor = url.searchParams.get('cursor')?.trim() || undefined;
            const cell = parseDisplayCellQuery(url);
            const display: HcDisplayFacts =
              fg || bg || cursor || cell
                ? {
                    fg: fg ?? this.activeDisplayFacts.fg,
                    bg: bg ?? this.activeDisplayFacts.bg,
                    cursor: cursor ?? this.activeDisplayFacts.cursor,
                    ...(cell || this.activeDisplayFacts.cell
                      ? { cell: cell ?? this.activeDisplayFacts.cell }
                      : {}),
                  }
                : { ...this.activeDisplayFacts };
            const upgraded = server.upgrade(req, {
              data: {
                kind: 'operator_terminal',
                operatorId: SUPERAGENT_OPERATOR_ID,
                cols,
                rows,
                observe,
                history,
                display,
                clientTokenId,
                windowId,
                lastPongAt: Date.now(),
              },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          const opTermMatch = /^\/ws\/operators\/([^/]+)\/terminal$/.exec(url.pathname);
          if (opTermMatch) {
            const operatorId = decodeURIComponent(opTermMatch[1]);
            const cols = clampWsCols(url.searchParams.get('cols'), 120);
            const rows = clampWsRows(url.searchParams.get('rows'), 40);
            const history = clampWsHistory(url.searchParams.get('history'), 500);
            const observe = url.searchParams.get('observe') !== 'false';
            const windowId = url.searchParams.get('window_id')?.trim() || null;
            const fg = url.searchParams.get('fg')?.trim() || undefined;
            const bg = url.searchParams.get('bg')?.trim() || undefined;
            const cursor = url.searchParams.get('cursor')?.trim() || undefined;
            const cell = parseDisplayCellQuery(url);
            const display: HcDisplayFacts =
              fg || bg || cursor || cell
                ? {
                    fg: fg ?? this.activeDisplayFacts.fg,
                    bg: bg ?? this.activeDisplayFacts.bg,
                    cursor: cursor ?? this.activeDisplayFacts.cursor,
                    ...(cell || this.activeDisplayFacts.cell
                      ? { cell: cell ?? this.activeDisplayFacts.cell }
                      : {}),
                  }
                : { ...this.activeDisplayFacts };
            const upgraded = server.upgrade(req, {
              data: {
                kind: 'operator_terminal',
                operatorId,
                cols,
                rows,
                observe,
                history,
                display,
                clientTokenId,
                windowId,
                lastPongAt: Date.now(),
              },
            });
            return upgraded ? undefined : new Response('WebSocket upgrade failed', { status: 500 });
          }

          return new Response('Unknown WebSocket route', { status: 404 });
        }

        return this.app.fetch(req);
      },
      websocket: {
        perMessageDeflate: true,
        backpressureLimit: MAX_WS_BACKPRESSURE_BYTES,
        maxPayloadLength: MAX_WS_PAYLOAD_BYTES,
        open: (ws) => {
          this.registerTokenSocket(ws);
          if (ws.data.kind === 'port_tunnel') {
            if (this.machines.isDisabled(ws.data.machine)) {
              ws.close(1001, 'machine_disabled');
              return;
            }
            if (this.portTunnelSockets.size >= MAX_GLOBAL_PORT_TUNNELS) {
              try {
                ws.sendText(
                  JSON.stringify({
                    type: 'error',
                    code: 'limit_exceeded',
                    message: `Active port tunnel limit reached (${MAX_GLOBAL_PORT_TUNNELS})`,
                  }),
                );
                ws.close(PORT_TUNNEL_CLOSE_LIMIT_EXCEEDED, 'limit_exceeded');
              } catch {
                // Ignore
              }
              return;
            }
            this.portTunnelSockets.add(ws);
            const session: PortTunnelController =
              ws.data.machine !== 'local' && ws.data.sshTarget
                ? new SshStdioPortTunnelSession(ws, {
                    machine: ws.data.machine,
                    sshTarget: ws.data.sshTarget,
                    port: ws.data.port,
                    onDispose: () => {
                      this.portTunnelSockets.delete(ws);
                    },
                  })
                : new PortTunnelSession(ws, {
                    port: ws.data.port,
                    onDispose: () => {
                      this.portTunnelSockets.delete(ws);
                    },
                  });
            ws.data.portTunnel = session;
            void session.start();
            return;
          }
          if (ws.data.kind === 'system_events') {
            this.systemEventSockets.add(ws);
            if (ws.data.desktopNotify) {
              this.desktopNotifySockets.add(ws);
            }
            ws.send(
              JSON.stringify({
                type: 'connected',
                channel: 'system',
                desktopNotify: ws.data.desktopNotify,
                serverId: this.identity.server_id,
                daemonInstanceId: this.daemonInstanceId,
              }),
            );
            return;
          }
          if (ws.data.kind === 'superagent_stream') {
            this.superagentStreamSockets.add(ws);
            ws.send(
              JSON.stringify({
                type: 'connected',
                channel: 'superagent',
                serverId: this.identity.server_id,
                daemonInstanceId: this.daemonInstanceId,
              }),
            );
            return;
          }
          if (ws.data.kind === 'mission_events') {
            const set = this.missionEventSockets.get(ws.data.missionId) ?? new Set();
            set.add(ws);
            this.missionEventSockets.set(ws.data.missionId, set);
            ws.send(
              JSON.stringify({
                type: 'connected',
                missionId: ws.data.missionId,
                daemonInstanceId: this.daemonInstanceId,
              }),
            );
            return;
          }
          ws.data.lastPongAt = Date.now();
          // Queue early input and demotion behind the initial asynchronous attach.
          ws.data.msgQueue = this.openTerminalWs(ws);
        },
        pong: (ws) => {
          if (ws.data.kind === 'node_terminal' || ws.data.kind === 'operator_terminal') {
            ws.data.lastPongAt = Date.now();
          }
        },
        message: (ws, message) => {
          if (ws.data.kind === 'system_events') {
            if (typeof message !== 'string' || message.length > 96) return;
            try {
              const probe = JSON.parse(message);
              if (probe?.type === 'ping' && Number.isSafeInteger(probe.id)) {
                ws.send(JSON.stringify({ type: 'pong', id: probe.id }));
              }
            } catch {
              // Ignore malformed probes on the event channel.
            }
            return;
          }
          if (ws.data.kind === 'port_tunnel') {
            ws.data.portTunnel?.handleWsMessage(message);
            return;
          }
          if (ws.data.kind !== 'node_terminal' && ws.data.kind !== 'operator_terminal') return;
          ws.data.lastPongAt = Date.now();
          const pending = (ws.data.pendingMessages ?? 0) + 1;
          if (pending > MAX_WS_PENDING_MESSAGES) {
            ws.data.closed = true;
            ws.data.attachStream?.close();
            ws.data.attachStream = undefined;
            try {
              ws.close(1008, 'message_queue_overflow');
            } catch {
              // Ignore
            }
            return;
          }
          ws.data.pendingMessages = pending;
          const prev = ws.data.msgQueue ?? Promise.resolve();
          ws.data.msgQueue = prev
            .then(() => this.handleTerminalWsMessage(ws, message))
            .catch(() => {})
            .finally(() => {
              if (ws.data.kind === 'node_terminal' || ws.data.kind === 'operator_terminal') {
                ws.data.pendingMessages = Math.max(0, (ws.data.pendingMessages ?? 1) - 1);
              }
            });
        },
        drain: (ws) => {
          if (ws.data.kind === 'port_tunnel') {
            ws.data.portTunnel?.handleWsDrain();
          }
        },
        close: (ws) => {
          this.unregisterTokenSocket(ws);
          if (ws.data.kind === 'port_tunnel') {
            this.portTunnelSockets.delete(ws);
            ws.data.portTunnel?.handleWsClose();
            ws.data.portTunnel = undefined;
            return;
          }
          if (ws.data.kind === 'system_events') {
            this.systemEventSockets.delete(ws);
            this.desktopNotifySockets.delete(ws);
            return;
          }
          if (ws.data.kind === 'superagent_stream') {
            this.superagentStreamSockets.delete(ws);
            return;
          }
          if (ws.data.kind === 'mission_events') {
            const set = this.missionEventSockets.get(ws.data.missionId);
            if (set) {
              set.delete(ws);
              if (set.size === 0) this.missionEventSockets.delete(ws.data.missionId);
            }
            return;
          }
          ws.data.closed = true;
          const key =
            ws.data.kind === 'operator_terminal'
              ? `operator:${ws.data.operatorId}`
              : `${ws.data.missionId}:${ws.data.nodeId}`;
          const nodeSet = this.terminalSocketsByNode.get(key);
          if (nodeSet) {
            nodeSet.delete(ws);
            if (nodeSet.size === 0) this.terminalSocketsByNode.delete(key);
          }
          if (this.terminalControllers.get(key) === ws) {
            this.terminalControllers.delete(key);
          }
          const stream = ws.data.attachStream;
          ws.data.attachStream = undefined;
          stream?.close();
        },
      },
    });

    const boundPort = this.server.port ?? requestedPort;
    this.tunnelManager.setLocalPort(boundPort);
    this.auth.replacePortOrigins(this.initialPort, boundPort);

    const localBindHost = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    const bootstrapCode = this.auth.createBootstrapCode();
    this.runtimeInfo = {
      pid: process.pid,
      host: this.host,
      port: boundPort,
      url: `http://${localBindHost}:${boundPort}`,
      ...(this.publicHubUrl ? { publicUrl: this.publicHubUrl } : {}),
      token: this.auth.secrets.uiToken,
      bootstrapCode,
      startedAt: Date.now(),
    };
    for (const row of this.store.listAllNodeRows()) {
      if (row.sessionYamlPending) this.bindings.repairProjection(row.missionId, row.id);
      if (row.sessionId && !row.sessionBindingState && row.client && row.reconcileState !== 'machine_offline') {
        void this.bindings.validateLegacy(row).catch(() => {});
      }
    }
    this.auth.writeDaemonJson(this.runtimeInfo);
    await this.feishu.start(this.enableBackgroundLoops);
    if (this.enableBackgroundLoops) this.memory.start();
    if (this.enableBackgroundLoops) this.papers.start();
    this.delivery.recoverRouterDeliveries();
    await this.superagent.recover();

    if (this.enableBackgroundLoops) {
      this.ptyHeartbeatTimer = setInterval(() => {
        this.sweepPtyHeartbeats();
      }, 15_000);
      if (typeof this.ptyHeartbeatTimer.unref === 'function') {
        this.ptyHeartbeatTimer.unref();
      }
      this.syncLocalMuhoSkill();
      this.seedActiveWorkingNodes();
      void this.harnessUpdater.warmLocalVersions();
      this.delivery.start();
      this.superagent.startBackgroundPolling();
      await this.startHcEventBridge();
      this.idleSweepTimer = setInterval(() => {
        if (this.idleSweep) return;
        this.idleSweep = this.sweepIdleAgents().catch(() => {
          this.idleAgents.clear();
        }).finally(() => { this.idleSweep = null; });
      }, 60_000);
      this.idleSweepTimer.unref();
      this.startKanbanWatchers();
      this.sleepMonitorTimer = setInterval(() => {
        if (this.sleepPollInFlight) return;
        this.sleepPollInFlight = true;
        void this.pollConnectivityAndSleep().finally(() => {
          this.sleepPollInFlight = false;
        });
      }, 5_000);
      if (typeof this.sleepMonitorTimer.unref === 'function') {
        this.sleepMonitorTimer.unref();
      }
      // Periodic background update check (notify-only; never auto-restarts)
      const runBackgroundUpdateChecks = () => {
        if (!this.updater.getStatus().config.autoCheck) return;
        void this.updater.checkForUpdates({ force: false }).catch(() => {});
        void this.hcUpdater
          .checkForUpdates({ force: false })
          .then((status) => {
            this.broadcastGlobalEvent({ type: 'system.hc_update_status', status });
          })
          .catch(() => {});
        void (async () => {
          const runtimeByClient = await this.collectLocalHarnessRuntimeInfo().catch(() => undefined);
          const status = await this.harnessUpdater.checkForUpdates({
            force: false,
            runtimeByClient,
          });
          this.broadcastGlobalEvent({ type: 'system.harness_update_status', status });
        })().catch(() => {});
      };

      const initialCheckTimer = setTimeout(() => {
        this.wakeFollowupTimers.delete(initialCheckTimer);
        runBackgroundUpdateChecks();
      }, 10_000);
      if (typeof initialCheckTimer.unref === 'function') initialCheckTimer.unref();
      this.wakeFollowupTimers.add(initialCheckTimer);

      this.updateCheckTimer = setInterval(runBackgroundUpdateChecks, 6 * 60 * 60 * 1000);
      if (typeof this.updateCheckTimer.unref === 'function') {
        this.updateCheckTimer.unref();
      }
      // Check Muho product releases more frequently (30 min; uses GitHub ETag 304 so unchanged polls cost 0 quota)
      this.muhoUpdateCheckTimer = setInterval(
        () => {
          if (this.updater.getStatus().config.autoCheck) {
            void this.updater.checkForUpdates({ force: false }).catch(() => {});
          }
        },
        30 * 60 * 1000,
      );
      if (typeof this.muhoUpdateCheckTimer.unref === 'function') {
        this.muhoUpdateCheckTimer.unref();
      }
    }

    return this.runtimeInfo;
  }

  private resolveTerminalWsTarget(
    data: Extract<WsData, { kind: 'node_terminal' | 'operator_terminal' }>,
  ): { key: string; address: string | null; label: string } {
    if (data.kind === 'operator_terminal') {
      const op = this.store.getOperatorSession(data.operatorId);
      return {
        key: `operator:${data.operatorId}`,
        address: op?.hcAddress ?? null,
        label: `Operator "${data.operatorId}"`,
      };
    }
    const nodeRow = this.store.getNodeRow(data.missionId, data.nodeId);
    return {
      key: `${data.missionId}:${data.nodeId}`,
      address: !nodeRow || nodeRow.idleReleasedAt || this.machines.isDisabled(nodeRow.hcMachine)
        ? null : nodeRow.hcAddress,
      label: `Node "${data.nodeId}"`,
    };
  }

  private async openTerminalWs(ws: ServerWebSocket<WsData>): Promise<void> {
    if (ws.data.kind !== 'node_terminal' && ws.data.kind !== 'operator_terminal') return;
    if (ws.data.closed || ws.readyState !== 1) return;
    const { cols, rows, observe, history } = ws.data;
    if (ws.data.kind === 'node_terminal') {
      const { missionId, nodeId } = ws.data;
      const releasing = this.idleReleases.get(`${missionId}:${nodeId}`);
      if (releasing) await releasing;
      if (ws.data.closed || ws.readyState !== 1) return;
    }
    const target = this.resolveTerminalWsTarget(ws.data);
    if (!target.address) {
      ws.send(
        JSON.stringify({ type: 'error', message: `${target.label} has no live hc terminal` }),
      );
      ws.close();
      return;
    }

    const key = target.key;
    this.idleAgents.delete(target.address);
    const peers = this.terminalSocketsByNode.get(key) ?? new Set();
    peers.add(ws);
    this.terminalSocketsByNode.set(key, peers);

    const currentController = this.terminalControllers.get(key);
    const sameWindowReconnect = Boolean(
      !observe &&
        currentController &&
        currentController !== ws &&
        ws.data.windowId &&
        (currentController.data.kind === 'node_terminal' ||
          currentController.data.kind === 'operator_terminal') &&
        currentController.data.windowId === ws.data.windowId,
    );
    if (sameWindowReconnect && currentController) {
      // ADR-0010 D3 §4: Same Desktop window reconnecting after sleep/tunnel drop inherits control seamlessly
      this.terminalControllers.delete(key);
      if (
        currentController.data.kind === 'node_terminal' ||
        currentController.data.kind === 'operator_terminal'
      ) {
        const staleStream = currentController.data.attachStream;
        currentController.data.attachStream = undefined;
        staleStream?.close();
      }
      try {
        currentController.close(4002, 'superseded_by_reconnect');
      } catch {
        // Ignore already closed socket
      }
    }
    const hasOtherController = Boolean(
      currentController && currentController !== ws && !sameWindowReconnect,
    );
    const effectiveObserve = observe || hasOtherController;
    ws.data.observe = effectiveObserve;
    if (!effectiveObserve) {
      this.terminalControllers.set(key, ws);
      if (ws.data.display) this.activeDisplayFacts = ws.data.display;
    }
    const owner = this.terminalControllers.get(key)?.data;
    const viewport = owner?.kind === 'node_terminal' || owner?.kind === 'operator_terminal'
      ? owner
      : undefined;

    try {
      const stream = await this.hc.terminalAttach({
        terminal: target.address,
        cols: viewport?.cols ?? cols,
        rows: viewport?.rows ?? rows,
        history,
        observe: effectiveObserve,
        resize_notifications: true,
        display: viewport?.display ?? this.activeDisplayFacts,
      });
      // Guard against fast WS close while terminalAttach was in flight (prevents leaked hc attachStream)
      if (ws.data.closed || ws.readyState !== 1) {
        stream.close();
        if (this.terminalControllers.get(key) === ws) {
          this.terminalControllers.delete(key);
        }
        return;
      }
      // A faster peer may have taken over while this controller was attaching.
      // Its demotion is queued and will attach a fresh observer for this socket.
      if (!effectiveObserve && this.terminalControllers.get(key) !== ws) {
        stream.close();
        return;
      }
      ws.data.attachStream = stream;

      ws.send(
        JSON.stringify({
          type: 'attached',
          terminal: target.address,
          observe: effectiveObserve,
          cols: viewport?.cols ?? stream.terminal?.cols ?? cols,
          rows: viewport?.rows ?? stream.terminal?.rows ?? rows,
        }),
      );

      stream.onData((chunk) => {
        try {
          if (ws.getBufferedAmount() > MAX_WS_BACKPRESSURE_BYTES) {
            if (ws.data.kind === 'node_terminal' || ws.data.kind === 'operator_terminal') {
              ws.data.closed = true;
            }
            stream.close();
            ws.close(1008, 'backpressure_exceeded');
            return;
          }
          // Negotiate compression for redraws and inline graphics, leave keystrokes alone.
          ws.send(chunk, chunk.byteLength >= 1024);
        } catch {
          stream.close();
        }
      });
      stream.onResize((sz) => {
        try {
          ws.send(JSON.stringify({ type: 'resize', cols: sz.cols, rows: sz.rows }));
        } catch {
          // Ignore
        }
      });
      stream.onClose((ev) => {
        if (
          (ws.data.kind !== 'node_terminal' && ws.data.kind !== 'operator_terminal') ||
          ws.data.attachStream !== stream
        ) {
          return;
        }
        try {
          ws.send(JSON.stringify({ type: 'closed', reason: ev.reason ?? 'closed' }));
          ws.close();
        } catch {
          // Ignore
        }
      });
    } catch (err) {
      ws.send(
        JSON.stringify({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        }),
      );
      ws.close();
    }
  }

  private async handleTerminalWsMessage(
    ws: ServerWebSocket<WsData>,
    message: string | Buffer,
  ): Promise<void> {
    if (ws.data.kind !== 'node_terminal' && ws.data.kind !== 'operator_terminal') return;
    if (ws.data.closed || ws.readyState !== 1) return;
    const key =
      ws.data.kind === 'operator_terminal'
        ? `operator:${ws.data.operatorId}`
        : `${ws.data.missionId}:${ws.data.nodeId}`;

    if (typeof message === 'string') {
      let cmd: {
        type?: string;
        data?: string;
        cols?: number;
        rows?: number;
        focused?: boolean;
        fg?: string;
        bg?: string;
        cursor?: string;
        cell?: [number, number];
      };
      try {
        const parsed = JSON.parse(message) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('non-object');
        }
        cmd = parsed as typeof cmd;
      } catch {
        // Fallback: raw text input ONLY when message is not a JSON control frame
        if (!ws.data.observe && this.terminalControllers.get(key) === ws) {
          ws.data.attachStream?.write(message);
        }
        return;
      }

      try {
        if (cmd.type === 'takeover') {
          if (typeof cmd.cols === 'number' && typeof cmd.rows === 'number') {
            ws.data.cols = clampWsCols(cmd.cols, ws.data.cols);
            ws.data.rows = clampWsRows(cmd.rows, ws.data.rows);
          }
          if (
            !ws.data.observe &&
            this.terminalControllers.get(key) === ws &&
            ws.data.attachStream
          ) {
            if (typeof cmd.cols === 'number' && typeof cmd.rows === 'number') {
              ws.data.attachStream.resize(ws.data.cols, ws.data.rows);
            }
            return;
          }
          const prev = this.terminalControllers.get(key);
          if (
            prev &&
            prev !== ws &&
            (prev.data.kind === 'node_terminal' || prev.data.kind === 'operator_terminal')
          ) {
            prev.data.observe = true;
            const prevOld = prev.data.attachStream;
            prev.data.attachStream = undefined;
            prevOld?.close();
            if (!prev.data.closed && prev.readyState === 1) {
              try {
                prev.send(JSON.stringify({ type: 'mode', observe: true }));
              } catch {
                // Ignore closing socket
              }
              prev.data.msgQueue = (prev.data.msgQueue ?? Promise.resolve())
                .then(() => {
                  if (
                    (prev.data.kind === 'node_terminal' || prev.data.kind === 'operator_terminal') &&
                    prev.data.observe && !prev.data.attachStream
                  ) {
                    return this.openTerminalWs(prev);
                  }
                })
                .catch(() => {});
            }
          }
          this.terminalControllers.set(key, ws);
          ws.data.observe = false;
          const prevStream = ws.data.attachStream;
          ws.data.attachStream = undefined;
          prevStream?.close();
          await this.openTerminalWs(ws);
          if (
            !ws.data.closed &&
            ws.readyState === 1 &&
            ws.data.attachStream &&
            this.terminalControllers.get(key) === ws
          ) {
            try {
              ws.send(JSON.stringify({ type: 'mode', observe: false }));
            } catch {
              // Ignore closing socket
            }
          }
          return;
        }

        if (cmd.type === 'release') {
          if (ws.data.observe && this.terminalControllers.get(key) !== ws) {
            return;
          }
          if (this.terminalControllers.get(key) === ws) {
            this.terminalControllers.delete(key);
          }
          ws.data.observe = true;
          const prevStream = ws.data.attachStream;
          ws.data.attachStream = undefined;
          prevStream?.close();
          await this.openTerminalWs(ws);
          if (!ws.data.closed && ws.readyState === 1 && ws.data.attachStream) {
            try {
              ws.send(JSON.stringify({ type: 'mode', observe: true }));
            } catch {
              // Ignore closing socket
            }
          }
          return;
        }

        if (cmd.type === 'resize' && typeof cmd.cols === 'number' && typeof cmd.rows === 'number') {
          ws.data.cols = clampWsCols(cmd.cols, ws.data.cols);
          ws.data.rows = clampWsRows(cmd.rows, ws.data.rows);
          if (!ws.data.observe && this.terminalControllers.get(key) === ws) {
            ws.data.attachStream?.resize(ws.data.cols, ws.data.rows);
          }
          return;
        }

        if (cmd.type === 'input' && typeof cmd.data === 'string') {
          if (!ws.data.observe && this.terminalControllers.get(key) === ws) {
            ws.data.attachStream?.write(cmd.data);
          }
          return;
        }

        if (cmd.type === 'focus' && typeof cmd.focused === 'boolean') {
          if (!ws.data.observe && this.terminalControllers.get(key) === ws) {
            ws.data.attachStream?.focus(cmd.focused);
          }
          return;
        }

        if (cmd.type === 'facts') {
          const nextCell = normalizeDisplayCell(cmd.cell);
          const nextDisplay: HcDisplayFacts = {
            fg:
              typeof cmd.fg === 'string' && cmd.fg.trim()
                ? cmd.fg.trim()
                : this.activeDisplayFacts.fg,
            bg:
              typeof cmd.bg === 'string' && cmd.bg.trim()
                ? cmd.bg.trim()
                : this.activeDisplayFacts.bg,
            cursor:
              typeof cmd.cursor === 'string' && cmd.cursor.trim()
                ? cmd.cursor.trim()
                : this.activeDisplayFacts.cursor,
            ...(nextCell || this.activeDisplayFacts.cell
              ? { cell: nextCell ?? this.activeDisplayFacts.cell }
              : {}),
          };
          ws.data.display = nextDisplay;
          if (!ws.data.observe && this.terminalControllers.get(key) === ws) {
            this.activeDisplayFacts = nextDisplay;
            ws.data.attachStream?.facts(nextDisplay);
          }
          return;
        }
      } catch {
        // Control frame error must NOT leak raw JSON into PTY stdin
      }
      return;
    }

    if (!ws.data.observe && this.terminalControllers.get(key) === ws) {
      ws.data.attachStream?.write(new Uint8Array(message));
    }
  }

  private startKanbanWatchers(): void {
    for (const m of this.store.listMissions()) {
      if (this.kanbanWatchers.has(m.id)) continue;
      try {
        this.kanban.syncFromDisk(m.id);
        const stop = this.kanban.watchCards(m.id, (syncedIds) => {
          this.broadcastMissionEvent(m.id, { type: 'kanban.synced', cardIds: syncedIds });
          this.scheduler.evaluateAndWakeDispatcher(m.id, 'kanban_disk_sync');
        });
        this.kanbanWatchers.set(m.id, stop);
      } catch {
        // Ignore watch errors on ephemeral/unwritable paths
      }
    }
  }

  private seedActiveWorkingNodes(nowTs = Date.now()): void {
    try {
      this.store.backfillActivityFromEventsIfEmpty(nowTs);
    } catch {
      // Best-effort backfill
    }
    this.lastActivityFlushAt = nowTs;
    for (const m of this.store.listMissions()) {
      for (const n of this.store.listNodeRows(m.id)) {
        if (n.hcStatus === 'working') {
          this.activeWorkingNodes.set(`node:${m.id}:${n.id}`, {
            missionId: m.id,
            sinceTs: nowTs,
          });
        }
      }
    }
    for (const op of this.store.listOperatorSessions()) {
      if (op.hcStatus === 'working') {
        this.activeWorkingNodes.set(`op:${op.id}`, {
          missionId: GLOBAL_ACTIVITY_MISSION_ID,
          sinceTs: nowTs,
        });
      }
    }
  }

  private trackActivityTransition(
    key: string,
    missionId: string,
    prevStatus: string | null,
    nextStatus: string | null,
    nowTs = Date.now(),
  ): void {
    try {
      if (nextStatus === 'working') {
        if (!this.activeWorkingNodes.has(key)) {
          this.activeWorkingNodes.set(key, { missionId, sinceTs: nowTs });
        }
        return;
      }

      const active = this.activeWorkingNodes.get(key);
      if (active) {
        this.activeWorkingNodes.delete(key);
        const spanEnd =
          nowTs - active.sinceTs <= MuhoDaemon.ACTIVITY_MAX_SPAN_CHUNK_MS
            ? nowTs
            : active.sinceTs + 60_000;
        this.store.recordActivitySpan(active.missionId, active.sinceTs, spanEnd);
      }

      const runs =
        prevStatus === 'working' && (nextStatus === 'idle' || nextStatus === 'done') ? 1 : 0;
      const errors = prevStatus !== 'error' && nextStatus === 'error' ? 1 : 0;
      const retries = prevStatus !== 'blocked' && nextStatus === 'blocked' ? 1 : 0;
      if (runs > 0 || errors > 0 || retries > 0) {
        this.store.recordActivityDelta({ missionId, ts: nowTs, runs, errors, retries });
      }
    } catch {
      // Activity telemetry must never interrupt state transitions
    }
  }

  private flushActiveWorkingNodes(nowTs = Date.now()): void {
    if (this.activeWorkingNodes.size === 0) return;
    try {
      for (const entry of this.activeWorkingNodes.values()) {
        if (nowTs <= entry.sinceTs) continue;
        const delta = nowTs - entry.sinceTs;
        const spanEnd =
          delta <= MuhoDaemon.ACTIVITY_MAX_SPAN_CHUNK_MS
            ? nowTs
            : entry.sinceTs + 60_000;
        this.store.recordActivitySpan(entry.missionId, entry.sinceTs, spanEnd);
        entry.sinceTs = nowTs;
      }
    } catch {
      // Best-effort rollup flush
    }
    this.lastActivityFlushAt = nowTs;
  }

  private async pollConnectivityAndSleep(): Promise<void> {
    // 0) Periodically flush in-flight working durations to SQLite activity_hourly
    const nowTs = Date.now();
    if (nowTs - this.lastActivityFlushAt >= MuhoDaemon.ACTIVITY_FLUSH_INTERVAL_MS) {
      this.flushActiveWorkingNodes(nowTs);
    }

    // 1) Detect OS sleep/wake clock jump + schedule delayed follow-up sweep for late error events
    const wake = this.recovery.checkClockJump();
    if (wake.woke) {
      for (const m of this.store.listMissions()) {
        this.recovery.triggerRecovery(m.id, 'system.wake');
      }
      const followUp = setTimeout(() => {
        this.wakeFollowupTimers.delete(followUp);
        for (const m of this.store.listMissions()) {
          this.recovery.triggerRecovery(m.id, 'system.wake');
        }
      }, 8_000);
      if (typeof followUp.unref === 'function') followUp.unref();
      this.wakeFollowupTimers.add(followUp);
    }

    // 2) Detect remote machine transitions: unreachable/needs_login -> connected
    const machines = await this.hc.machineList().catch(() => []);
    for (const machine of machines) {
      const prev = this.lastMachineStates.get(machine.name);
      this.lastMachineStates.set(machine.name, machine.state);
      if (machine.state === 'connected' && this.pendingMachineEnables.delete(machine.name)) {
        await this.restoreMachineTransports(machine.name);
      }
      if ((prev === 'unreachable' || prev === 'needs_login') && machine.state === 'connected') {
        for (const m of this.store.listMissions()) {
          const marked = this.recovery.markMachineReconnected(m.id, machine.name);
          for (const nid of marked) {
            this.store.patchNodeRuntime(m.id, nid, { reconcileState: 'synced' });
            this.subs.autoResolveNodeStateItems({
              missionId: m.id,
              nodeId: nid,
              reason: `Auto-resolved: machine "${machine.name}" reconnected`,
              kinds: ['machine_offline'],
            });
          }
          if (marked.length > 0) {
            this.recovery.triggerRecovery(m.id, 'machine.reconnected');
          }
        }
      }
    }
  }

  private cancelStartupTrustProbe(address: string): void {
    const probe = this.startupProbes.get(address);
    if (probe?.timer) clearTimeout(probe.timer);
    this.startupProbes.delete(address);
  }

  private scheduleStartupTrustProbe(target: TrustTarget, address: string, launchAt = Date.now()): void {
    if (this.trustStopped || !address) return;
    if (target.kind === 'node') {
      this.recentNodeLaunchAt.set(target.missionId + ':' + target.nodeId, launchAt);
    } else {
      this.recentOperatorLaunchAt.set(target.operatorId, launchAt);
    }
    for (const [oldAddress, { target: old }] of this.startupProbes) {
      if (oldAddress === address ||
          (old.kind === 'node' && target.kind === 'node' &&
            old.missionId === target.missionId && old.nodeId === target.nodeId) ||
          (old.kind === 'operator' && target.kind === 'operator' && old.operatorId === target.operatorId)) {
        this.cancelStartupTrustProbe(oldAddress);
      }
    }
    const probe: StartupProbe = { target, launchAt };
    if (target.kind === 'node') {
      const row = this.store.getNodeRow(target.missionId, target.nodeId);
      if (!row?.client || row.ownership !== 'managed' || row.deliveryHold || row.idleReleasedAt) return;
      probe.sessionLaunchId = row.sessionLaunchId;
    }
    this.startupProbes.set(address, probe);
    const current = () => this.startupProbes.get(address) === probe;
    const schedule = (delay: number) => {
      if (!current()) return;
      const left = launchAt + 120_000 - Date.now();
      if (left <= 0) return this.cancelStartupTrustProbe(address);
      probe.timer = setTimeout(() => {
        if (!current()) return;
        if (!this.enableBackgroundLoops || Date.now() >= launchAt + 120_000) {
          this.cancelStartupTrustProbe(address);
          return;
        }
        void this.withTerminalLock(address, async () => {
          if (!current()) return;
          const live = await this.hc.terminalGet(address);
          if (!current()) return;
          if (live.state !== 'live' || live.turn !== 0) return this.cancelStartupTrustProbe(address);
          if (target.kind === 'node') {
            await this.tryAutoConfirmNodeTrust(target.missionId, target.nodeId, live);
          } else {
            await this.tryAutoConfirmOperatorTrust(target.operatorId, live);
          }
        }).catch(() => {}).finally(() => schedule(Math.min(delay * 2, 12_000)));
      }, this.enableBackgroundLoops ? Math.min(delay, left) : left);
      probe.timer.unref?.();
    };
    schedule(1500);
  }

  private trustPath(path: string, machine: string): string {
    if (machine !== 'local') return path;
    const resolved = this.resolveLocalWorkspacePath(path);
    try {
      return realpathSync(resolved);
    } catch {
      return resolved;
    }
  }

  private async tryAutoConfirmNodeTrust(missionId: string, nodeId: string, term: HcTerminal): Promise<boolean> {
    const probe = this.startupProbes.get(term.address);
    if (probe?.target.kind !== 'node' || probe.target.missionId !== missionId || probe.target.nodeId !== nodeId) return false;
    const row = this.store.getNodeRow(missionId, nodeId);
    if (!row?.client || row.ownership !== 'managed' || row.hcAddress !== term.address ||
        row.deliveryHold || row.idleReleasedAt || row.sessionLaunchId !== probe.sessionLaunchId) return false;
    const workspace = this.trustPath(row.effectiveWorkspacePath ?? row.workspacePath, row.hcMachine);
    const repository = row.isolation === 'git-worktree' ? this.trustPath(row.workspacePath, row.hcMachine) : undefined;
    const current = (live: HcTerminal) => {
      if (this.startupProbes.get(term.address) !== probe || this.bindings.isChanging(missionId, nodeId)) return false;
      const latest = this.store.getNodeRow(missionId, nodeId);
      return live.labels['muho.mission'] === missionId && live.labels['muho.node'] === nodeId &&
        !live.labels['muho.operator_id'] && latest?.hcAddress === live.address &&
        latest.client === row.client && latest.ownership === 'managed' &&
        !latest.deliveryHold && !latest.idleReleasedAt && latest.sessionLaunchId === probe.sessionLaunchId && latest.hcMachine === row.hcMachine &&
        latest.workspacePath === row.workspacePath && latest.isolation === row.isolation &&
        latest.effectiveWorkspacePath === row.effectiveWorkspacePath &&
        this.store.getMissionRow(missionId)?.archivedAt === null;
    };
    const match = await this.workspaceTrust.tryConfirm(this.hc, term, {
      client: row.client, workspace, repository, machine: row.hcMachine, launchAt: probe.launchAt, current,
    });
    if (!match || !current(term)) return false;
    this.cancelStartupTrustProbe(term.address);
    this.store.appendEvent({
      missionId, actorNode: 'system:trust', targetNode: nodeId, kind: 'node.trust_auto_confirmed',
      payload: { hcAddress: term.address, kind: match.kind, keys: match.keys },
    });
    return true;
  }

  private async tryAutoConfirmOperatorTrust(operatorId: string, term: HcTerminal): Promise<boolean> {
    const probe = this.startupProbes.get(term.address);
    if (probe?.target.kind !== 'operator' || probe.target.operatorId !== operatorId) return false;
    const row = this.store.getOperatorSession(operatorId);
    if (!row || row.client === 'terminal' || row.hcAddress !== term.address) return false;
    const workspace = operatorId === SUPERAGENT_OPERATOR_ID ? this.superagent.superagentDir : row.cwd || this.muhoHome;
    const current = (live: HcTerminal) => {
      if (this.startupProbes.get(term.address) !== probe) return false;
      const latest = this.store.getOperatorSession(operatorId);
      return live.labels['muho.role'] === 'operator' && live.labels['muho.operator_id'] === operatorId &&
        !live.labels['muho.node'] && latest?.hcAddress === live.address && !latest.pauseId &&
        latest.client === row.client && latest.cwd === row.cwd;
    };
    const match = await this.workspaceTrust.tryConfirm(this.hc, term, {
      client: row.client, workspace: this.trustPath(workspace, 'local'),
      machine: 'local', launchAt: probe.launchAt, current,
    });
    if (!match || !current(term)) return false;
    this.cancelStartupTrustProbe(term.address);
    return true;
  }

  async stop(): Promise<void> {
    this.trustStopped = true;
    for (const address of this.startupProbes.keys()) this.cancelStartupTrustProbe(address);
    if (this.idleSweepTimer) clearInterval(this.idleSweepTimer);
    this.idleSweepTimer = null;
    this.idleAgents.clear();
    await this.idleSweep;
    await this.memory.stop();
    await this.papers.dispose();
    await this.feishu.stop();
    if (this.ptyHeartbeatTimer) {
      clearInterval(this.ptyHeartbeatTimer);
      this.ptyHeartbeatTimer = null;
    }
    if (this.sleepMonitorTimer) {
      clearInterval(this.sleepMonitorTimer);
      this.sleepMonitorTimer = null;
    }
    if (this.updateCheckTimer) {
      clearInterval(this.updateCheckTimer);
      this.updateCheckTimer = null;
    }
    if (this.muhoUpdateCheckTimer) {
      clearInterval(this.muhoUpdateCheckTimer);
      this.muhoUpdateCheckTimer = null;
    }
    for (const t of this.wakeFollowupTimers) {
      clearTimeout(t);
    }
    this.wakeFollowupTimers.clear();
    for (const stopWatch of this.kanbanWatchers.values()) {
      stopWatch();
    }
    this.kanbanWatchers.clear();
    this.superagent.dispose();
    this.subs.dispose();
    this.delivery.stop();
    this.flushActiveWorkingNodes();
    this.activeWorkingNodes.clear();
    this.hcEventSub?.close();
    this.hcEventSub = null;
    for (const peers of this.terminalSocketsByNode.values()) {
      for (const ws of peers) {
        if (ws.data.kind === 'node_terminal' || ws.data.kind === 'operator_terminal') {
          ws.data.closed = true;
          const s = ws.data.attachStream;
          ws.data.attachStream = undefined;
          s?.close();
        }
      }
    }
    this.terminalSocketsByNode.clear();
    this.terminalControllers.clear();
    for (const ws of [...this.portTunnelSockets]) {
      if (ws.data.kind === 'port_tunnel') {
        ws.data.portTunnel?.forceClose(1001, 'server_stopping');
        ws.data.portTunnel = undefined;
      }
    }
    this.portTunnelSockets.clear();
    this.missionEventSockets.clear();
    this.systemEventSockets.clear();
    this.superagentStreamSockets.clear();
    this.desktopNotifySockets.clear();
    this.socketsByTokenId.clear();
    this.tunnelManager.stopAll();
    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
    try {
      this.dbHandle.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Best-effort WAL checkpoint before closing DB
    }
    this.dbHandle.close();
  }
}
