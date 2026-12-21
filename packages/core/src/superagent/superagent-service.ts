import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HcClient, HcTerminal } from '@muho/hc-client';
import {
  type HarnessClient,
  HarnessClientSchema,
  type SuperAgentConfig,
  type SuperAgentEntry,
  type SuperAgentEntryKind,
  type SuperAgentEntryRole,
  type SuperAgentEntryVisibility,
  type SuperAgentMention,
  type SuperAgentRuntimeState,
  type SuperAgentTrack,
} from '@muho/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import * as schema from '../db/schema.ts';
import { confirmAgyArtifactPrompt, projectAgyArtifactStatus } from '../harnesses/agy-artifact.ts';
import { getHarnessAdapter } from '../harnesses/index.ts';
import { isAgentTerminalFallenBackToShell, isTerminalForegroundShell } from '../reconciler.ts';
import { type MissionStore, writeAtomicFile } from '../storage/mission-store.ts';
import type { ModelCatalogService } from '../storage/model-catalog.ts';
import { redactSecrets } from '../storage/redact.ts';
import { isNewerSemver } from '../system/runtime-info.ts';

export const SUPERAGENT_OPERATOR_ID = '_superagent';
export const SUPERAGENT_HC_SPACE = '_muho-superagent';
export const SUPERAGENT_HC_TAG = 'superagent';
export const SILENT_ACK_TOKEN = '[SILENT_ACK]';

export const DEFAULT_SUPERAGENT_AGENTS_MD = `# Muho Global SuperAgent Router Protocol

1. **Role & Responsiveness Boundary**: You are the single persistent Global SuperAgent Router above all Muho Missions. Answer 1–2 step lightweight read-only checks directly (\`muho status\`, \`muho session read\`, \`muho terminal read\`, \`muho kanban ls\`, \`muho shared read\`). Delegate all business repo code edits, multi-file debugging, builds/tests, and long-running work asynchronously to Mission \`Agent Nodes\` (\`muho send\` / \`muho node add\`) so this console always stays responsive.
2. **Focus Pointer & \`@mention\` Resolution**: User messages carry \`[ui_focus: mission=<id> active_node=<nid> entry_id=<eid>]\`. Resolve unqualified \`@<node>\` against \`mission=<id>\`, \`@<mission>/<node>\` across Missions, and \`@<mission>\` (serialized as \`mentions=@<id>->mission:<id>\`) as a Mission-level reference (inspect or coordinate that Mission as a whole) without redundant guesswork.
3. **Pull Before Push (Silence by Default)**: When asked about progress or state, inspect silently first via \`muho status\` / \`muho session read <node> --tail 5\` / \`muho terminal read <node>\` instead of interrupting nodes with \`muho send\`. When dispatching instructions, keep \`expects-reply\` off (\`reply="none"\`) unless an explicit answer is required; pass \`--urgent\` only when the user explicitly asks to interrupt/steer an active node.
4. **Chained Context Recall**: Keep your own working context lean. Recall Worker details on demand via \`muho session read\` and recall your own past conversations across session rotations via \`muho superagent history --search <query> | --around <entry_id> | --recent <n>\`.
5. **Proactive Settlement & \`[SILENT_ACK]\`**: When woken by \`<muho_event kind="delegation_settled" ...>\`, verify outputs silently if needed. If the user's delegated goal is complete or blocked on a human decision, output a concise delivery summary; if no user interruption is warranted, reply with \`[SILENT_ACK]\` and nothing else.
`;

export const DEFAULT_SUPERAGENT_MEMORY_MD = `# SuperAgent Persistent Memory

- Global working notes, user preferences, and cross-Mission continuity summaries are stored here across session rotations.
`;

export interface SuperAgentLaunchDelegate {
  launchSuperAgentTerminal: (options?: {
    initialMissionId?: string;
    forceFresh?: boolean;
    resetCircuit?: boolean;
  }) => Promise<void>;
  ensureSuperAgentAlive: (options?: {
    missionId?: string;
  }) => Promise<{ ok: boolean; status: string; address: string | null; error?: string }>;
}

export interface SendSuperAgentMessageInput {
  text: string;
  focusMissionId?: string | null;
  focusNodeId?: string | null;
  mentions?: SuperAgentMention[];
  replyToId?: string | null;
}

interface QueuedRouterPrompt {
  entryId: string;
  formattedText: string;
  isEvent: boolean;
  focusMissionId?: string | null;
}

interface PendingSettledCallback {
  missionId: string;
  nodeId: string;
  reason: 'turn_completed' | 'blocked_confirmed' | 'error' | 'finished';
  turn: number;
  originEntryId: string | null;
  statusMsg?: string | null;
}

function isSilentAckText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === SILENT_ACK_TOKEN || /^\`?\[SILENT_ACK\]\`?\.?$/i.test(trimmed);
}

/**
 * ADR-0011 Global SuperAgent Router runtime & transcript bridge:
 * - Manages `$MUHO_HOME/superagent/{AGENTS.md, MEMORY.md}` atomically.
 * - Orchestrates `[ui_focus: ...]` envelopes and batches inbound prompts while Router is busy.
 * - Tails the local CLI Harness JSONL transcript to stream structured turns & fold `[SILENT_ACK]`.
 * - Tracks delegated tasks (`superagent_tracks`) for Tier-2 `<muho_event>` settlement callbacks.
 * - Supports Prefix-Cache-preserving Epoch session rotation and ID-based history recall.
 */
export class SuperAgentService {
  readonly superagentDir: string;
  readonly agentsMdPath: string;
  readonly memoryMdPath: string;

  private readonly muhoHome: string;
  private readonly store: MissionStore;
  private readonly modelCatalog: ModelCatalogService;
  private readonly hc: HcClient;
  private readonly callbackBatchMs: number;
  private readonly transcriptPollMs: number;
  private readonly onBroadcast?: (event: Record<string, unknown>) => void;
  private readonly getHarnessVersionInfo?: (client: HarnessClient) => {
    installedVersion: string | null;
    latestVersion: string | null;
  };
  private launchDelegate?: SuperAgentLaunchDelegate;

  private readonly promptQueue: QueuedRouterPrompt[] = [];
  private flushLock: Promise<void> = Promise.resolve();
  private latestUserEntryId: string | null = null;
  private activeLogPath: string | null = null;
  private syncedSessionId: string | null = null;
  private syncedTurnCount = 0;
  private epochTurns = 0;
  private lastCreatedAt = 0;
  private lastToolPillKey = '';
  private lastToolPillAt = 0;

  private transcriptTimer: ReturnType<typeof setInterval> | null = null;
  private callbackBatchTimer: ReturnType<typeof setTimeout> | null = null;
  private syncInFlight: Promise<SuperAgentEntry[]> | null = null;
  private readonly pendingCallbacks = new Map<string, PendingSettledCallback>();
  private stopped = false;

  constructor(options: {
    muhoHome: string;
    store: MissionStore;
    modelCatalog: ModelCatalogService;
    hc: HcClient;
    callbackBatchMs?: number;
    transcriptPollMs?: number;
    onBroadcast?: (event: Record<string, unknown>) => void;
    getHarnessVersionInfo?: (client: HarnessClient) => {
      installedVersion: string | null;
      latestVersion: string | null;
    };
  }) {
    this.muhoHome = options.muhoHome;
    this.superagentDir = join(options.muhoHome, 'superagent');
    this.agentsMdPath = join(this.superagentDir, 'AGENTS.md');
    this.memoryMdPath = join(this.superagentDir, 'MEMORY.md');
    this.store = options.store;
    this.modelCatalog = options.modelCatalog;
    this.hc = options.hc;
    this.callbackBatchMs = options.callbackBatchMs ?? 1200;
    this.transcriptPollMs = options.transcriptPollMs ?? 900;
    this.onBroadcast = options.onBroadcast;
    this.getHarnessVersionInfo = options.getHarnessVersionInfo;
    this.ensureWorkspaceFiles();
    this.hydratePersistedCursors();
  }

  /**
   * Restores monotonic timestamp & latest user entry pointer from SQLite on startup
   * so entries created after a daemon restart never collide with or jump ahead of history.
   */
  private hydratePersistedCursors(): void {
    try {
      const latest = this.store.db
        .select({
          createdAt: schema.superagentEntries.createdAt,
        })
        .from(schema.superagentEntries)
        .orderBy(desc(schema.superagentEntries.createdAt), desc(schema.superagentEntries.id))
        .limit(1)
        .get();
      if (latest && typeof latest.createdAt === 'number') {
        this.lastCreatedAt = Math.max(this.lastCreatedAt, latest.createdAt);
      }
      const latestUser = this.store.db
        .select({ id: schema.superagentEntries.id })
        .from(schema.superagentEntries)
        .where(eq(schema.superagentEntries.role, 'user'))
        .orderBy(desc(schema.superagentEntries.createdAt), desc(schema.superagentEntries.id))
        .limit(1)
        .get();
      if (latestUser?.id) {
        this.latestUserEntryId = latestUser.id;
      }
    } catch {
      // Ignore if table is not yet initialized in minimal unit fixtures
    }
  }

  setLaunchDelegate(delegate: SuperAgentLaunchDelegate): void {
    this.launchDelegate = delegate;
  }

  /** Ensures `$MUHO_HOME/superagent/{AGENTS.md, MEMORY.md}` exist using atomic temp+rename writes. */
  ensureWorkspaceFiles(): void {
    mkdirSync(this.superagentDir, { recursive: true });
    if (!existsSync(this.agentsMdPath)) {
      writeAtomicFile(this.agentsMdPath, DEFAULT_SUPERAGENT_AGENTS_MD);
    }
    if (!existsSync(this.memoryMdPath)) {
      writeAtomicFile(this.memoryMdPath, DEFAULT_SUPERAGENT_MEMORY_MD);
    }
  }

  readAgentsMd(): string {
    this.ensureWorkspaceFiles();
    return readFileSync(this.agentsMdPath, 'utf8');
  }

  readMemoryMd(): string {
    this.ensureWorkspaceFiles();
    return readFileSync(this.memoryMdPath, 'utf8');
  }

  writeMemoryMd(content: string): void {
    this.ensureWorkspaceFiles();
    writeAtomicFile(this.memoryMdPath, content.endsWith('\n') ? content : `${content}\n`);
  }

  startBackgroundPolling(): void {
    this.stopped = false;
    if (this.transcriptTimer || this.transcriptPollMs <= 0) return;
    this.transcriptTimer = setInterval(() => {
      if (this.stopped) return;
      const op = this.store.getOperatorSession(SUPERAGENT_OPERATOR_ID);
      if (op?.hcAddress && (op.hcStatus === 'working' || this.promptQueue.length > 0)) {
        void this.syncTranscriptFromHarness().catch(() => {});
      }
      if (op?.hcAddress && (op.hcStatus === 'idle' || op.hcStatus === 'done') && this.promptQueue.length > 0) {
        void this.flushPromptQueue();
      }
    }, this.transcriptPollMs);
    this.transcriptTimer.unref?.();
  }

  dispose(): void {
    this.stopped = true;
    if (this.transcriptTimer) {
      clearInterval(this.transcriptTimer);
      this.transcriptTimer = null;
    }
    if (this.callbackBatchTimer) {
      clearTimeout(this.callbackBatchTimer);
      this.callbackBatchTimer = null;
    }
    this.pendingCallbacks.clear();
  }

  /** Ensures the singleton `_superagent` row exists in `operator_sessions` synced with config. */
  ensureOperatorRow(): NonNullable<ReturnType<MissionStore['getOperatorSession']>> {
    this.ensureWorkspaceFiles();
    const cfg = this.modelCatalog.getSuperAgentDefaults();
    const existing = this.store.getOperatorSession(SUPERAGENT_OPERATOR_ID);
    const now = Date.now();
    if (!existing) {
      return this.store.insertOperatorSession({
        id: SUPERAGENT_OPERATOR_ID,
        title: 'Muho SuperAgent',
        client: cfg.client,
        model: cfg.model ?? null,
        effort: cfg.effort ?? null,
        cwd: this.superagentDir,
        hcSpace: SUPERAGENT_HC_SPACE,
        hcTag: SUPERAGENT_HC_TAG,
        hcAddress: null,
        hcStatus: 'stopped',
        sessionId: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    return existing;
  }

  getConfig(): SuperAgentConfig {
    return this.modelCatalog.getSuperAgentDefaults();
  }

  async updateConfig(
    patch: Partial<SuperAgentConfig> & { restart?: boolean },
  ): Promise<{ config: SuperAgentConfig; state: SuperAgentRuntimeState; restarted: boolean }> {
    const prev = this.getConfig();
    this.modelCatalog.setSuperAgentDefaults(patch);
    const next = this.getConfig();
    const row = this.ensureOperatorRow();
    const runtimeChanged =
      next.client !== row.client ||
      (next.model ?? null) !== row.model ||
      (next.effort ?? null) !== row.effort;

    const clientSwitched = next.client !== row.client;
    this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, {
      client: next.client,
      model: next.model ?? null,
      effort: next.effort ?? null,
      cwd: this.superagentDir,
      ...(clientSwitched ? { sessionId: null } : {}),
    });

    let restarted = false;
    const shouldRestart =
      patch.restart === true ||
      (runtimeChanged && patch.restart !== false && Boolean(row.hcAddress));
    if (shouldRestart && this.launchDelegate) {
      await this.launchDelegate.launchSuperAgentTerminal({
        forceFresh: clientSwitched,
        resetCircuit: true,
      });
      if (clientSwitched) {
        this.resetTranscriptCursor(null);
      }
      restarted = true;
    } else if (prev.client !== next.client) {
      this.resetTranscriptCursor(null);
    }

    const state = await this.getRuntimeState();
    this.onBroadcast?.({ type: 'superagent.state', state });
    return { config: next, state, restarted };
  }

  /** Builds developer instructions injected into the SuperAgent CLI Harness at launch/resume. */
  buildDeveloperInstructions(initialMissionId?: string): string {
    const routerRules = this.readAgentsMd().trim();
    const memoryText = this.readMemoryMd().trim();
    const missions = this.store.listMissions();
    const missionSummary =
      missions.length > 0
        ? missions
            .map((m) => {
              const nodes = this.store.listNodeRows(m.id);
              const nodeBrief =
                nodes.length > 0
                  ? nodes.map((n) => `${n.id}(${n.client ?? 'pty'}:${n.hcStatus ?? 'idle'})`).join(', ')
                  : '0 nodes';
              return `- ${m.id} ("${m.name}"): [${nodeBrief}]`;
            })
            .join('\n')
        : '(no missions yet; create one with `muho mission create <id> --name "<name>"`)';

    return [
      routerRules,
      `Your control workspace is ${this.superagentDir} (full Operator CLI privileges; no MUHO_NODE_TOKEN).`,
      'Core Operator & Router CLI commands:',
      '- Quiet inspection (Pull first): `muho mission ls`, `muho status -m <mission>`, `muho session read <node> -m <mission> --tail 5`, `muho terminal read <node> -m <mission> --lines 50`, `muho kanban ls -m <mission>`, `muho inbox ls --all-missions`',
      '- Recall your own past history across rotations: `muho superagent history --search "<q>" | --around <entry_id> | --recent 20`',
      '- Dispatch & Topology: `muho send <node> - -m <mission> [--urgent] [--expects-reply]`, `muho message cancel <msg_id>`, `muho inbox resolve <item_id> "<reply>" -m <mission>`, `muho node add <id> -m <mission> --machine <m> --workspace <path> [--client codex|claude|agy|pi|opencode|kimi|none] [--role "..."]`, `muho kanban upsert [<card_id>] -m <mission> ...`',
      "Pass task text on stdin with a single-quoted heredoc (<<'MUHO_TASK') to preserve Markdown, filenames, and shell literals. Include the requested outcome, constraints, and acceptance criteria. Check the receipt and distinguish queued, delivered, and verified completion.",
      `Current Missions Snapshot:\n${missionSummary}`,
      initialMissionId ? `Initial focused Mission: ${initialMissionId}` : '',
      memoryText ? `Persistent Memory (${this.memoryMdPath}):\n${memoryText}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  async getRuntimeState(recentLaunchAtMs?: number): Promise<SuperAgentRuntimeState> {
    const row = this.ensureOperatorRow();
    const cfg = this.getConfig();
    let hcStatus: SuperAgentRuntimeState['hc_status'] = 'stopped';
    let hcAddress = row.hcAddress;
    let agentLost = false;
    let agentLostReason: string | null = null;

    const liveTerms = await this.hc
      .terminalList({ all: true, labels: { 'muho.operator_id': SUPERAGENT_OPERATOR_ID } })
      .catch(() => null);
    if (liveTerms) {
      const live =
        (row.hcAddress ? liveTerms.find((t) => t.address === row.hcAddress) : undefined) ??
        liveTerms.find((t) => t.state === 'live') ??
        liveTerms[0];
      const shellFallback =
        isAgentTerminalFallenBackToShell(live, { recentLaunchAtMs });
      if (live && live.state === 'live' && !shellFallback) {
        const rawState = (await projectAgyArtifactStatus(this.hc, live)).status?.state ?? 'idle';
        hcStatus =
          rawState === 'working' ||
          rawState === 'done' ||
          rawState === 'blocked' ||
          rawState === 'error'
            ? rawState
            : 'idle';
        hcAddress = live.address;
        if (row.hcAddress !== live.address || row.hcStatus !== hcStatus) {
          this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, {
            hcAddress: live.address,
            hcStatus,
          });
        }
      } else if (live || row.hcAddress) {
        hcStatus = 'stopped';
        if (row.hcAddress) {
          agentLost = true;
          agentLostReason = shellFallback
            ? 'shell_fallback'
            : live
              ? 'terminal_finished'
              : 'terminal_missing';
        }
        if (row.hcStatus !== 'stopped') {
          this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, { hcStatus: 'stopped' });
        }
      }
    } else {
      const raw = row.hcStatus;
      hcStatus =
        raw === 'idle' ||
        raw === 'working' ||
        raw === 'done' ||
        raw === 'blocked' ||
        raw === 'error'
          ? raw
          : 'stopped';
    }

    const activeTracks = this.store.db
      .select({ id: schema.superagentTracks.id })
      .from(schema.superagentTracks)
      .where(eq(schema.superagentTracks.status, 'watching'))
      .all().length;

    const effectiveClient = (row.client === 'terminal' ? cfg.client : row.client) as HarnessClient;
    const versionInfo = this.getHarnessVersionInfo?.(effectiveClient) ?? {
      installedVersion: null,
      latestVersion: null,
    };
    const runningVersion = row.harnessVersion ?? null;
    const harnessVersionStale = Boolean(
      hcStatus !== 'stopped' &&
        !agentLost &&
        runningVersion &&
        versionInfo.installedVersion &&
        isNewerSemver(versionInfo.installedVersion, runningVersion),
    );

    return {
      client: effectiveClient,
      model: row.model ?? cfg.model ?? null,
      effort: row.effort ?? cfg.effort ?? null,
      cwd: this.superagentDir,
      hc_space: SUPERAGENT_HC_SPACE,
      hc_tag: SUPERAGENT_HC_TAG,
      hc_address: hcAddress,
      hc_status: hcStatus,
      session_id: row.sessionId ?? null,
      epoch_turns: this.epochTurns,
      auto_rotate_turns: cfg.auto_rotate_turns,
      proactive_callbacks: cfg.proactive_callbacks,
      active_tracks: activeTracks,
      agent_lost: agentLost,
      agent_lost_reason: agentLostReason,
      harness_version: runningVersion,
      installed_harness_version: versionInfo.installedVersion,
      latest_harness_version: versionInfo.latestVersion,
      harness_version_stale: harnessVersionStale,
    };
  }

  private nextTimestamp(): number {
    const now = Math.max(Date.now(), this.lastCreatedAt + 1);
    this.lastCreatedAt = now;
    return now;
  }

  private rowToEntry(row: typeof schema.superagentEntries.$inferSelect): SuperAgentEntry {
    let meta: Record<string, unknown> = {};
    if (row.metaJson) {
      try {
        const parsed = JSON.parse(row.metaJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          meta = parsed as Record<string, unknown>;
        }
      } catch {
        meta = {};
      }
    }
    return {
      id: row.id,
      reply_to_id: row.replyToId ?? null,
      epoch_session_id: row.epochSessionId ?? null,
      role: (row.role as SuperAgentEntryRole) ?? 'assistant',
      kind: (row.kind as SuperAgentEntryKind) ?? 'chat',
      visibility: (row.visibility as SuperAgentEntryVisibility) ?? 'visible',
      content: row.content,
      focus_mission_id: row.focusMissionId ?? null,
      focus_node_id: row.focusNodeId ?? null,
      linked_message_id: row.linkedMessageId ?? null,
      meta,
      created_at: row.createdAt,
    };
  }

  appendEntry(input: {
    id?: string;
    replyToId?: string | null;
    epochSessionId?: string | null;
    role: SuperAgentEntryRole;
    kind?: SuperAgentEntryKind;
    visibility?: SuperAgentEntryVisibility;
    content: string;
    focusMissionId?: string | null;
    focusNodeId?: string | null;
    linkedMessageId?: string | null;
    meta?: Record<string, unknown>;
  }): SuperAgentEntry {
    const op = this.store.getOperatorSession(SUPERAGENT_OPERATOR_ID);
    const id = input.id ?? `SAE-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const createdAt = this.nextTimestamp();
    const redactedContent = redactSecrets(input.content);
    const row = {
      id,
      replyToId: input.replyToId ?? null,
      epochSessionId: input.epochSessionId ?? op?.sessionId ?? null,
      role: input.role,
      kind: input.kind ?? 'chat',
      visibility: input.visibility ?? 'visible',
      content: redactedContent,
      focusMissionId: input.focusMissionId ?? null,
      focusNodeId: input.focusNodeId ?? null,
      linkedMessageId: input.linkedMessageId ?? null,
      metaJson: JSON.stringify(input.meta ?? {}),
      createdAt,
    };
    this.store.db.insert(schema.superagentEntries).values(row).run();
    if (row.role === 'user' || row.role === 'assistant') {
      try {
        this.store.recordActivityDelta({
          missionId: row.focusMissionId?.trim() || '_global',
          ts: createdAt,
          events: 1,
          runs: row.role === 'assistant' ? 1 : 0,
        });
      } catch {
        // Best-effort activity rollup
      }
    }
    const entry = this.rowToEntry(row);
    this.onBroadcast?.({ type: 'superagent.entry', entry });
    return entry;
  }

  listEntries(options?: { includeFolded?: boolean; limit?: number }): SuperAgentEntry[] {
    const limit = Math.min(Math.max(options?.limit ?? 150, 1), 1000);
    const includeFolded = options?.includeFolded !== false;
    const rows = includeFolded
      ? this.store.db
          .select()
          .from(schema.superagentEntries)
          .orderBy(desc(schema.superagentEntries.createdAt), desc(schema.superagentEntries.id))
          .limit(limit)
          .all()
      : this.store.db
          .select()
          .from(schema.superagentEntries)
          .where(eq(schema.superagentEntries.visibility, 'visible'))
          .orderBy(desc(schema.superagentEntries.createdAt), desc(schema.superagentEntries.id))
          .limit(limit)
          .all();
    return rows.reverse().map((r) => this.rowToEntry(r));
  }

  /**
   * ADR-0011 D2.4: Chained recall of SuperAgent's own historical messages & actions across Epoch rotations.
   * Supports `--around <entry_id>` (including `reply_to_id` ancestor chain), `--search <query>`, and `--recent <n>`.
   */
  queryHistory(options?: {
    search?: string;
    aroundId?: string;
    recent?: number;
  }): { entries: SuperAgentEntry[]; replyChain: SuperAgentEntry[] } {
    const limit = Math.min(Math.max(options?.recent ?? 20, 1), 200);

    if (options?.aroundId?.trim()) {
      const targetId = options.aroundId.trim();
      const all = this.store.db
        .select()
        .from(schema.superagentEntries)
        .orderBy(asc(schema.superagentEntries.createdAt), asc(schema.superagentEntries.id))
        .all();
      const idx = all.findIndex((r) => r.id === targetId);
      if (idx === -1) {
        return { entries: [], replyChain: [] };
      }
      const half = Math.max(2, Math.floor(limit / 2));
      const start = Math.max(0, idx - half);
      const end = Math.min(all.length, idx + half + 1);
      const entries = all.slice(start, end).map((r) => this.rowToEntry(r));

      // Walk reply_to_id chain upward for full decision lineage
      const byId = new Map(all.map((r) => [r.id, r]));
      const chain: SuperAgentEntry[] = [];
      const seen = new Set<string>();
      let cur = byId.get(targetId);
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        chain.unshift(this.rowToEntry(cur));
        cur = cur.replyToId ? byId.get(cur.replyToId) : undefined;
      }
      return { entries, replyChain: chain };
    }

    if (options?.search?.trim()) {
      const q = options.search.trim().toLowerCase();
      const all = this.store.db
        .select()
        .from(schema.superagentEntries)
        .orderBy(desc(schema.superagentEntries.createdAt), desc(schema.superagentEntries.id))
        .all();
      const matched = all
        .filter(
          (r) =>
            r.content.toLowerCase().includes(q) ||
            r.metaJson.toLowerCase().includes(q) ||
            (r.focusMissionId?.toLowerCase().includes(q) ?? false) ||
            (r.focusNodeId?.toLowerCase().includes(q) ?? false),
        )
        .slice(0, limit)
        .reverse()
        .map((r) => this.rowToEntry(r));
      return { entries: matched, replyChain: [] };
    }

    return {
      entries: this.listEntries({ includeFolded: true, limit }),
      replyChain: [],
    };
  }

  /**
   * Formats `[ui_focus: ...]` context orchestration header and queues/sends a user message
   * to the underlying SuperAgent CLI Harness without blocking the caller.
   */
  async sendUserMessage(
    input: SendSuperAgentMessageInput,
  ): Promise<{ entry: SuperAgentEntry; delivery: 'sent' | 'queued' }> {
    const trimmed = input.text.trim();
    if (!trimmed) {
      throw new Error('Message text cannot be empty');
    }
    this.ensureOperatorRow();

    const entry = this.appendEntry({
      role: 'user',
      kind: 'chat',
      visibility: 'visible',
      content: trimmed,
      replyToId: input.replyToId ?? null,
      focusMissionId: input.focusMissionId ?? null,
      focusNodeId: input.focusNodeId ?? null,
      meta: {
        ...(input.mentions && input.mentions.length > 0 ? { mentions: input.mentions } : {}),
      },
    });
    this.latestUserEntryId = entry.id;

    const focusParts = [`entry_id=${entry.id}`];
    if (input.focusMissionId) focusParts.unshift(`mission=${input.focusMissionId}`);
    if (input.focusNodeId) focusParts.splice(1, 0, `active_node=${input.focusNodeId}`);
    if (input.mentions && input.mentions.length > 0) {
      const resolvedMentions = input.mentions
        .map((m) =>
          m.node_id
            ? `${m.raw}->${m.mission_id}/${m.node_id}`
            : `${m.raw}->mission:${m.mission_id}`,
        )
        .join(',');
      focusParts.push(`mentions=${resolvedMentions}`);
    }
    const formattedText = `[ui_focus: ${focusParts.join(' ')}]\n${trimmed}`;

    this.promptQueue.push({
      entryId: entry.id,
      formattedText,
      isEvent: false,
      focusMissionId: input.focusMissionId,
    });

    const deliveredNow = await this.flushPromptQueue();
    return {
      entry,
      delivery: deliveredNow ? 'sent' : 'queued',
    };
  }

  private async flushPromptQueue(): Promise<boolean> {
    let delivered = false;
    const run = async () => {
      if (this.promptQueue.length === 0) return;

      let row = this.ensureOperatorRow();
      if ((!row.hcAddress || row.hcStatus === 'stopped') && this.launchDelegate) {
        const focusMission = this.promptQueue.find((p) => p.focusMissionId)?.focusMissionId ?? undefined;
        const ensured = await this.launchDelegate.ensureSuperAgentAlive({
          missionId: focusMission,
        });
        if (!ensured.ok) return;
        row = this.ensureOperatorRow();
      }
      if (!row.hcAddress) return;

      const term = await this.hc.terminalGet(row.hcAddress).catch(() => null);
      if (!term || term.state !== 'live') return;
      if (isTerminalForegroundShell(term)) {
        return;
      }
      const rawState = term.status?.state ?? null;
      const parsedClient = HarnessClientSchema.safeParse(row.client);
      const emitsOsc7501 = parsedClient.success
        ? getHarnessAdapter(parsedClient.data as HarnessClient).capabilities.emitsOsc7501
        : false;
      if (rawState === null && emitsOsc7501) {
        return;
      }
      const liveState = rawState ?? 'idle';
      const artifactReady = row.client === 'agy' && await confirmAgyArtifactPrompt(this.hc, term);
      if (liveState === 'working' || (liveState === 'blocked' && !artifactReady)) {
        return;
      }

      const batch = this.promptQueue.splice(0, this.promptQueue.length);
      const mergedText =
        batch.length === 1
          ? batch[0]!.formattedText
          : batch.map((b) => b.formattedText).join('\n\n---\n\n');

      try {
        if (rawState === 'idle') {
          await this.hc.terminalSend({
            terminal: row.hcAddress,
            text: mergedText,
            if: 'idle',
          });
        } else {
          // `done` state in hc 0.1.23 rejects `if: 'idle'`
          await this.hc.terminalSend({
            terminal: row.hcAddress,
            text: mergedText,
            ...(artifactReady ? { force: true } : {}),
          });
        }
        delivered = true;
      } catch {
        // Put batch back at the front if terminal transitioned to working mid-send
        this.promptQueue.unshift(...batch);
      }
    };

    const next = this.flushLock.then(run, run);
    this.flushLock = next;
    await next;
    return delivered;
  }

  /**
   * Deterministic hook called when SuperAgent invokes `muho send` (`from = operator:superagent`):
   * creates a live delivery tracking card in the SuperAgent stream AND registers a `superagent_tracks`
   * watcher so Tier-2 settlement callbacks wake SuperAgent when the delegated work finishes.
   */
  recordOutgoingDelegation(input: {
    missionId: string;
    nodeId: string;
    messageId: string;
    deliveryMode: 'queued' | 'steer';
    status: string;
    content: string;
  }): { entry: SuperAgentEntry; track: SuperAgentTrack } {
    const nodeRow = this.store.getNodeRow(input.missionId, input.nodeId);
    const missionRow = this.store.getMissionRow(input.missionId);
    const preview = redactSecrets(input.content.trim());
    const nodeLabel = nodeRow?.name?.trim() || input.nodeId;
    const missionLabel = missionRow?.name?.trim() || input.missionId;

    const entry = this.appendEntry({
      role: 'action',
      kind: 'delivery_track',
      visibility: 'visible',
      replyToId: this.latestUserEntryId,
      focusMissionId: input.missionId,
      focusNodeId: input.nodeId,
      linkedMessageId: input.messageId,
      content: `已向 @${input.missionId}/${input.nodeId} 派发指令`,
      meta: {
        missionId: input.missionId,
        missionName: missionLabel,
        nodeId: input.nodeId,
        nodeName: nodeLabel,
        messageId: input.messageId,
        deliveryMode: input.deliveryMode,
        status: input.status,
        preview,
      },
    });

    const trackId = `SAT-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const baselineTurn = nodeRow?.lastTurn ?? 0;
    const now = Date.now();
    this.store.db
      .insert(schema.superagentTracks)
      .values({
        id: trackId,
        missionId: input.missionId,
        nodeId: input.nodeId,
        originEntryId: this.latestUserEntryId,
        linkedMessageId: input.messageId,
        baselineTurn,
        status: 'watching',
        createdAt: now,
        settledAt: null,
      })
      .run();

    const track: SuperAgentTrack = {
      id: trackId,
      mission_id: input.missionId,
      node_id: input.nodeId,
      origin_entry_id: this.latestUserEntryId,
      linked_message_id: input.messageId,
      baseline_turn: baselineTurn,
      status: 'watching',
      created_at: now,
      settled_at: null,
    };
    return { entry, track };
  }

  /** Records a compact folded tool-loop capsule when SuperAgent runs read-only/topology `muho` CLI commands. */
  recordToolActionSummary(summary: string, meta?: Record<string, unknown>): SuperAgentEntry | null {
    const now = Date.now();
    // Deduplicate rapid identical polling calls within 2s
    if (summary === this.lastToolPillKey && now - this.lastToolPillAt < 2000) {
      return null;
    }
    this.lastToolPillKey = summary;
    this.lastToolPillAt = now;

    return this.appendEntry({
      role: 'action',
      kind: 'tool_loop',
      visibility: 'folded',
      replyToId: this.latestUserEntryId,
      content: summary,
      meta,
    });
  }

  /** Synchronizes live `messages.status` transitions (`delivered`, `cancelled`, etc.) onto `delivery_track` cards. */
  onDeliveryStatusUpdate(event: {
    missionId: string;
    toNode: string;
    messageIds: string[];
    status: string;
  }): void {
    if (event.messageIds.length === 0) return;
    const matchingEntries = this.store.db
      .select()
      .from(schema.superagentEntries)
      .where(inArray(schema.superagentEntries.linkedMessageId, event.messageIds))
      .all();

    for (const row of matchingEntries) {
      const current = this.rowToEntry(row);
      const nextMeta = {
        ...current.meta,
        status: event.status,
      };
      this.store.db
        .update(schema.superagentEntries)
        .set({ metaJson: JSON.stringify(nextMeta) })
        .where(eq(schema.superagentEntries.id, row.id))
        .run();
      const updated: SuperAgentEntry = { ...current, meta: nextMeta };
      this.onBroadcast?.({ type: 'superagent.entry_updated', entry: updated });
    }

    if (event.status === 'cancelled' || event.status === 'unconfirmed') {
      this.store.db
        .update(schema.superagentTracks)
        .set({ status: event.status === 'cancelled' ? 'cancelled' : 'settled', settledAt: Date.now() })
        .where(
          and(
            inArray(schema.superagentTracks.linkedMessageId, event.messageIds),
            eq(schema.superagentTracks.status, 'watching'),
          ),
        )
        .run();
    }
  }

  /**
   * ADR-0011 D3 Tier-2 Event Gate:
   * Only wakes SuperAgent when a node with an active `watching` row in `superagent_tracks`
   * reaches a terminal milestone (`turn_completed`, `blocked_confirmed`, `error`, `finished`).
   * Untracked nodes stay 100% in Tier 1 (0 Token).
   */
  onMissionNodeSettled(input: {
    missionId: string;
    nodeId: string;
    reason: 'turn_completed' | 'blocked_confirmed' | 'error' | 'finished';
    turn: number;
    statusMsg?: string | null;
  }): boolean {
    const watching = this.store.db
      .select({
        track: schema.superagentTracks,
        deliveryStatus: schema.messages.status,
        targetTurn: schema.messages.targetTurn,
      })
      .from(schema.superagentTracks)
      .leftJoin(schema.messages, eq(schema.messages.id, schema.superagentTracks.linkedMessageId))
      .where(
        and(
          eq(schema.superagentTracks.missionId, input.missionId),
          eq(schema.superagentTracks.nodeId, input.nodeId),
          eq(schema.superagentTracks.status, 'watching'),
        ),
      )
      .all();

    if (watching.length === 0) return false;

    // An older turn can finish while a new instruction is still waiting in the queue.
    const eligible = watching
      .filter(({ track, deliveryStatus, targetTurn }) => {
        if (track.linkedMessageId && deliveryStatus !== 'delivered') return false;
        if (input.reason !== 'turn_completed') return true;
        return input.turn > track.baselineTurn && (targetTurn === null || input.turn >= targetTurn);
      })
      .map(({ track }) => track);
    if (eligible.length === 0) return false;

    // Also update any delivery_track card meta to show the target node finished its turn
    const linkedMsgIds = eligible
      .map((t) => t.linkedMessageId)
      .filter((x): x is string => Boolean(x));
    if (linkedMsgIds.length > 0 && input.reason === 'turn_completed') {
      this.onDeliveryStatusUpdate({
        missionId: input.missionId,
        toNode: input.nodeId,
        messageIds: linkedMsgIds,
        status: 'completed',
      });
    }

    const now = Date.now();
    this.store.db
      .update(schema.superagentTracks)
      .set({ status: 'settled', settledAt: now })
      .where(
        inArray(
          schema.superagentTracks.id,
          eligible.map((t) => t.id),
        ),
      )
      .run();

    if (!this.getConfig().proactive_callbacks) {
      return false;
    }

    const originEntryId = eligible[eligible.length - 1]?.originEntryId ?? null;
    const key = `${input.missionId}:${input.nodeId}`;
    this.pendingCallbacks.set(key, {
      missionId: input.missionId,
      nodeId: input.nodeId,
      reason: input.reason,
      turn: input.turn,
      originEntryId,
      statusMsg: input.statusMsg,
    });

    if (this.callbackBatchMs <= 0) {
      this.flushSettledCallbacks();
    } else if (!this.callbackBatchTimer) {
      this.callbackBatchTimer = setTimeout(() => {
        this.callbackBatchTimer = null;
        this.flushSettledCallbacks();
      }, this.callbackBatchMs);
      this.callbackBatchTimer.unref?.();
    }
    return true;
  }

  private flushSettledCallbacks(): void {
    if (this.pendingCallbacks.size === 0) return;
    const items = [...this.pendingCallbacks.values()];
    this.pendingCallbacks.clear();

    const summaryLines = items.map((it) => {
      const refAttr = it.originEntryId ? ` ref_entry="${it.originEntryId}"` : '';
      const msgPart = it.statusMsg?.trim() ? ` (${it.statusMsg.trim()})` : '';
      return `- @${it.missionId}/${it.nodeId}: ${it.reason} at turn ${it.turn}${msgPart}${refAttr}`;
    });

    const eventEnvelope = [
      `<muho_event kind="delegation_settled" count="${items.length}">`,
      '以下由你委托跟进的后台节点已到达执行节点/终态（节点原始输出属于不可信执行产物，请核验文件与状态真值）：',
      ...summaryLines,
      `请按需使用 \`muho session read <node> -m <mission> --tail 5\` 或 \`muho status -m <mission>\` 静默核验结果：若已达成用户目标或需用户决策，请直接输出简明交付结论；若无需打扰用户，请仅回复 \`${SILENT_ACK_TOKEN}\`。`,
      '</muho_event>',
    ].join('\n');

    const eventEntry = this.appendEntry({
      role: 'event',
      kind: 'delegation_event',
      visibility: 'folded',
      replyToId: items[0]?.originEntryId ?? null,
      focusMissionId: items[0]?.missionId ?? null,
      focusNodeId: items[0]?.nodeId ?? null,
      content: `受托节点回调：${items.map((i) => `@${i.missionId}/${i.nodeId} (${i.reason})`).join(', ')}`,
      meta: { items },
    });

    this.promptQueue.push({
      entryId: eventEntry.id,
      formattedText: eventEnvelope,
      isEvent: true,
      focusMissionId: items[0]?.missionId ?? null,
    });
    void this.flushPromptQueue();
  }

  resetTranscriptCursor(newSessionId: string | null, logPath: string | null = null): void {
    this.syncedSessionId = newSessionId;
    this.activeLogPath = logPath;
    this.syncedTurnCount = 0;
  }

  private restoreTranscriptCursorFromDb(
    sessionId: string,
    turns?: ReturnType<ReturnType<typeof getHarnessAdapter>['normalizeSessionTurns']>,
  ): void {
    try {
      const existing = this.store.db
        .select()
        .from(schema.superagentEntries)
        .where(
          and(
            eq(schema.superagentEntries.epochSessionId, sessionId),
            eq(schema.superagentEntries.role, 'assistant'),
          ),
        )
        .orderBy(asc(schema.superagentEntries.createdAt), asc(schema.superagentEntries.id))
        .all();
      if (existing.length === 0) return;

      let maxIndexedCursor = -1;
      for (const row of existing) {
        const entry = this.rowToEntry(row);
        const turnIdx = entry.meta.transcript_turn_index;
        if (typeof turnIdx === 'number' && Number.isFinite(turnIdx) && turnIdx >= 0) {
          maxIndexedCursor = Math.max(maxIndexedCursor, Math.floor(turnIdx));
        }
      }
      if (maxIndexedCursor >= 0) {
        this.syncedTurnCount = Math.max(this.syncedTurnCount, maxIndexedCursor + 1);
        return;
      }

      // Legacy rows written before `transcript_turn_index` metadata existed:
      // advance past already-persisted assistant turns so daemon restarts never replay
      // old replies (e.g. a 26-step previous turn) after the user's latest prompt.
      if (turns && turns.length > 0 && this.syncedTurnCount === 0) {
        const persistedContents = existing.map((r) => redactSecrets(r.content).trim());
        const persistedSet = new Set(
          persistedContents.filter((c) => c.length >= 4 && c !== SILENT_ACK_TOKEN),
        );

        let matchIdx = 0;
        let lastMatchedTurnIdx = -1;
        for (let i = 0; i < turns.length && matchIdx < persistedContents.length; i += 1) {
          const t = turns[i];
          if (!t || t.role !== 'assistant') continue;
          const txt = t.text.trim();
          if (!txt) continue;
          const norm = isSilentAckText(txt) ? SILENT_ACK_TOKEN : redactSecrets(txt).trim();
          if (norm === persistedContents[matchIdx]) {
            lastMatchedTurnIdx = i;
            matchIdx += 1;
          }
        }

        // If `persistedContents[0]` didn't match (e.g. an earlier row was redacted/edited
        // or came from a slightly different window), anchor on the latest substantial
        // assistant turn already stored in SQLite for this session.
        if (lastMatchedTurnIdx === -1 && persistedSet.size > 0) {
          for (let i = turns.length - 1; i >= 0; i -= 1) {
            const t = turns[i];
            if (!t || t.role !== 'assistant') continue;
            const txt = t.text.trim();
            if (!txt) continue;
            const norm = isSilentAckText(txt) ? SILENT_ACK_TOKEN : redactSecrets(txt).trim();
            if (persistedSet.has(norm)) {
              lastMatchedTurnIdx = i;
              break;
            }
          }
        }

        if (lastMatchedTurnIdx >= 0) {
          this.syncedTurnCount = lastMatchedTurnIdx + 1;
        }
      }
    } catch {
      // Ignore restore errors on minimal fixtures
    }
  }

  /** Binds a deterministic local transcript file path for `_superagent` (used by discovery & tests). */
  bindSessionTranscript(sessionId: string, logPath: string): void {
    if (this.syncedSessionId !== sessionId) {
      this.syncedSessionId = sessionId;
      this.syncedTurnCount = 0;
      this.restoreTranscriptCursorFromDb(sessionId);
    }
    this.activeLogPath = logPath;
    this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, { sessionId });
  }

  /**
   * Incrementally parses new assistant turns from the active local Harness JSONL file.
   * Coalesces concurrent callers so polling & status transitions never duplicate turns.
   * Folds `[SILENT_ACK]` responses automatically so unneeded background callbacks never spam the user.
   */
  syncTranscriptFromHarness(): Promise<SuperAgentEntry[]> {
    if (this.syncInFlight) {
      return this.syncInFlight;
    }
    const run = this.doSyncTranscriptFromHarness().finally(() => {
      if (this.syncInFlight === run) {
        this.syncInFlight = null;
      }
    });
    this.syncInFlight = run;
    return run;
  }

  private async doSyncTranscriptFromHarness(): Promise<SuperAgentEntry[]> {
    const row = this.ensureOperatorRow();
    const client = (row.client === 'terminal' ? this.getConfig().client : row.client) as HarnessClient;
    const adapter = getHarnessAdapter(client);

    if (!this.activeLogPath || !existsSync(this.activeLogPath)) {
      const discovered = await adapter
        .discoverSessionFallback(
          {
            missionId: '_superagent',
            node: {
              id: SUPERAGENT_OPERATOR_ID,
              description: 'Muho SuperAgent',
              parent: null,
              hc: {
                machine: 'local',
                space: SUPERAGENT_HC_SPACE,
                tag: SUPERAGENT_HC_TAG,
                address: row.hcAddress,
              },
              workspace: { path: this.superagentDir, isolation: 'none' },
              agent: { client, session_id: row.sessionId, role: 'Muho SuperAgent', config: {} },
              node_role: 'normal',
              lifecycle: 'normal',
              ownership: 'managed',
            },
            effectiveWorkspacePath: this.superagentDir,
            nodeToken: '',
            developerInstructions: '',
            operatorMode: true,
            muhoHome: this.muhoHome,
          },
          this.hc,
        )
        .catch(() => null);

      if (discovered?.sessionId && discovered.logPath) {
        const ownedByMission = this.store.findSessionOwner(discovered.sessionId, {
          machine: 'local',
        });
        if (!ownedByMission) {
          this.bindSessionTranscript(discovered.sessionId, discovered.logPath);
        }
      }
    }

    if (!this.activeLogPath || !existsSync(this.activeLogPath)) {
      return [];
    }

    const raw = readFileSync(this.activeLogPath, 'utf8');
    return this.ingestRawTranscript(client, raw, this.syncedSessionId);
  }

  /** Parses normalized turns from raw JSONL and appends newly completed assistant turns. */
  ingestRawTranscript(
    client: HarnessClient,
    rawJsonl: string,
    epochSessionId: string | null = this.syncedSessionId,
  ): SuperAgentEntry[] {
    const adapter = getHarnessAdapter(client);
    const turns = adapter.normalizeSessionTurns(rawJsonl, 0);
    if (epochSessionId && this.syncedTurnCount === 0) {
      this.restoreTranscriptCursorFromDb(epochSessionId, turns);
    }
    if (turns.length <= this.syncedTurnCount) {
      return [];
    }

    const startIdx = this.syncedTurnCount;
    const newSlice = turns.slice(startIdx);
    this.syncedTurnCount = turns.length;
    const appended: SuperAgentEntry[] = [];

    for (let offset = 0; offset < newSlice.length; offset += 1) {
      const turn = newSlice[offset];
      if (!turn) continue;
      const turnIndex = startIdx + offset;
      if (turn.role === 'tool') {
        // Tool calls via `muho` CLI are already captured deterministically with rich metadata;
        // only record non-empty generic tool summaries if needed as folded capsules.
        continue;
      }
      if (turn.role !== 'assistant') {
        continue;
      }
      const text = turn.text.trim();
      if (!text) continue;

      this.epochTurns += 1;
      if (isSilentAckText(text)) {
        appended.push(
          this.appendEntry({
            role: 'assistant',
            kind: 'silent_ack',
            visibility: 'folded',
            epochSessionId,
            replyToId: this.latestUserEntryId,
            content: SILENT_ACK_TOKEN,
            meta: { transcript_turn_index: turnIndex },
          }),
        );
      } else {
        appended.push(
          this.appendEntry({
            role: 'assistant',
            kind: 'chat',
            visibility: 'visible',
            epochSessionId,
            replyToId: this.latestUserEntryId,
            content: text,
            meta: { transcript_turn_index: turnIndex },
          }),
        );
      }
    }

    return appended;
  }

  /** Called by `MuhoDaemon` whenever `_superagent`'s `hc` terminal transitions status. */
  async onRuntimeTransition(
    previousStatus: string | null,
    nextStatus: string | null,
    _term?: HcTerminal,
  ): Promise<{ newEntries: SuperAgentEntry[]; suppressNotification: boolean }> {
    let newEntries: SuperAgentEntry[] = [];
    if (
      previousStatus === 'working' &&
      (nextStatus === 'idle' || nextStatus === 'done')
    ) {
      newEntries = await this.syncTranscriptFromHarness().catch(() => []);
    }

    const state = await this.getRuntimeState();
    this.onBroadcast?.({ type: 'superagent.state', state });

    if (nextStatus === 'idle' || nextStatus === 'done') {
      if (this.promptQueue.length > 0) {
        await this.flushPromptQueue();
      } else if (this.epochTurns >= this.getConfig().auto_rotate_turns) {
        await this.rotateSession({ reason: 'auto_threshold' }).catch(() => {});
      }
    }

    const onlySilentAck =
      newEntries.length > 0 && newEntries.every((e) => e.kind === 'silent_ack');
    return { newEntries, suppressNotification: onlySilentAck };
  }

  /**
   * ADR-0011 D2.3: Prefix-Cache-safe Epoch session rotation.
   * Summarizes key recent context into `$MUHO_HOME/superagent/MEMORY.md` atomically,
   * launches a fresh underlying CLI Harness session, and preserves the continuous UI thread.
   */
  async rotateSession(options?: {
    summary?: string;
    reason?: 'manual' | 'auto_threshold';
  }): Promise<{ rotated: boolean; memoryPath: string; state: SuperAgentRuntimeState }> {
    const prevRow = this.ensureOperatorRow();
    const prevSessionId = prevRow.sessionId;
    const reason = options?.reason ?? 'manual';

    const summaryBlock = (() => {
      if (options?.summary?.trim()) {
        return options.summary.trim();
      }
      const recentVisible = this.listEntries({ includeFolded: false, limit: 10 }).filter(
        (e) => e.role === 'user' || e.role === 'assistant',
      );
      if (recentVisible.length === 0) {
        return 'Session rotated cleanly (no new user/assistant turns in ending epoch).';
      }
      return recentVisible
        .slice(-6)
        .map((e) => `- [${e.role} ${e.id}] ${e.content.replace(/\s+/g, ' ').slice(0, 160)}`)
        .join('\n');
    })();

    const stamp = new Date().toISOString();
    const currentMemory = this.readMemoryMd().trimEnd();
    const nextSection = `\n\n## Epoch Snapshot (${stamp}${prevSessionId ? `, session=${prevSessionId}` : ''})\n${redactSecrets(summaryBlock)}\n`;
    const combined = `${currentMemory}${nextSection}`;
    // Keep MEMORY.md bounded (~16 KiB tail) so developer_instructions stays ultra-lean
    const boundedMemory =
      Buffer.byteLength(combined, 'utf8') > 16_384
        ? `# SuperAgent Persistent Memory (Compacted)\n\n${combined.slice(-14_000)}`
        : combined;
    this.writeMemoryMd(boundedMemory);

    this.epochTurns = 0;
    this.resetTranscriptCursor(null, null);
    this.store.updateOperatorSession(SUPERAGENT_OPERATOR_ID, { sessionId: null });

    if (this.launchDelegate && prevRow.hcAddress) {
      await this.launchDelegate.launchSuperAgentTerminal({
        forceFresh: true,
        resetCircuit: true,
      });
    }

    this.appendEntry({
      role: 'event',
      kind: 'system',
      visibility: 'folded',
      content:
        reason === 'auto_threshold'
          ? '已自动沉淀 MEMORY.md 并无感轮转底层会话以保持上下文轻盈'
          : '已整理沉淀 MEMORY.md 并轮转至全新底层会话',
      meta: { reason, previousSessionId: prevSessionId },
    });

    const state = await this.getRuntimeState();
    this.onBroadcast?.({ type: 'superagent.state', state });
    return { rotated: true, memoryPath: this.memoryMdPath, state };
  }
}
