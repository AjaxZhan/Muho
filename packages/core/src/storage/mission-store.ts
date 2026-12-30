import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  type KnowledgeRef,
  type MissionFile,
  type MissionFileInput,
  MissionFileSchema,
  type MissionRecoveryConfig,
  type MissionSchedulerConfig,
  type MissionTemplate,
  type NodeConfig,
  type OverleafBinding,
  parseMissionYaml,
  patchMissionMetaInYaml,
  patchNodeRuntimeInYaml,
} from '@muho/shared';
import { and, count, desc, eq, gte, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { parseDocument, stringify } from 'yaml';
import { type CompletionIntent, newCompletionId } from '../daemon/completion-state.ts';
import type { MuhoDb } from '../db/index.ts';
import * as schema from '../db/schema.ts';
import { redactSecrets } from './redact.ts';

export const GLOBAL_ACTIVITY_MISSION_ID = '_global';
export const ACTIVITY_HOUR_MS = 3_600_000;

function pauseOverleaf(binding: OverleafBinding, reason: string): OverleafBinding {
  return { ...binding, state: 'paused', generation: randomUUID(), error: reason };
}

export function nodeWorkspaceChanged(previous: typeof schema.nodes.$inferSelect, node: NodeConfig) {
  return (
    previous.hcMachine !== node.hc.machine ||
    previous.workspacePath !== node.workspace.path ||
    previous.isolation !== node.workspace.isolation ||
    previous.inheritFrom !== (node.workspace.inherit_from ?? null)
  );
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

export function hourBucketStart(ts: number): number {
  return Math.floor(ts / ACTIVITY_HOUR_MS) * ACTIVITY_HOUR_MS;
}

export function classifyActivityEvent(kind: string): {
  events: number;
  runs: number;
  retries: number;
  errors: number;
} | null {
  if (kind === 'terminal.read') return null;
  const retries =
    kind === 'recovery.auto_resume_triggered' ||
    kind === 'node.auto_recovered' ||
    kind === 'node.interrupted' ||
    kind === 'message.unconfirmed'
      ? 1
      : 0;
  const errors = kind === 'message.delivery_error' ? 1 : 0;
  const runs =
    kind === 'message.delivered' ||
    kind === 'message.steer' ||
    kind === 'scheduler.dispatcher_woken' ||
    kind === 'terminal.exec'
      ? 1
      : 0;
  return { events: 1, runs, retries, errors };
}

const SESSION_ACTIVITY_MAX_GAP_MS = 5 * 60_000;
export const SESSION_ACTIVITY_CACHE_MAX_ENTRIES = 256;

interface CachedSessionFileActivity {
  mtimeMs: number;
  size: number;
  /** Per UTC hour bucket inside this session file. */
  byBucket: Map<number, { busyMs: number; turns: number; steps: number }>;
}

const sessionActivityCache = new Map<string, CachedSessionFileActivity>();

function trimSessionActivityCacheLru(maxEntries: number): number {
  const cap = Math.max(0, Math.floor(maxEntries));
  let evicted = 0;
  while (sessionActivityCache.size > cap) {
    const oldestKey = sessionActivityCache.keys().next().value;
    if (oldestKey === undefined) break;
    sessionActivityCache.delete(oldestKey);
    evicted += 1;
  }
  return evicted;
}

/**
 * Evicts cached session-mirror activity entries older than the active 24h window
 * and enforces the LRU entry limit so long-running daemons stay memory-bounded.
 */
export function pruneSessionActivityCache(
  windowStartTs: number,
  maxEntries = SESSION_ACTIVITY_CACHE_MAX_ENTRIES,
): number {
  let evicted = 0;
  for (const [key, entry] of sessionActivityCache) {
    if (entry.mtimeMs < windowStartTs) {
      sessionActivityCache.delete(key);
      evicted += 1;
    }
  }
  evicted += trimSessionActivityCacheLru(maxEntries);
  return evicted;
}

export function getSessionActivityCacheStats(): { size: number; keys: string[] } {
  return {
    size: sessionActivityCache.size,
    keys: [...sessionActivityCache.keys()],
  };
}

export function clearSessionActivityCache(): void {
  sessionActivityCache.clear();
}

function parseSessionLineTimestampMs(obj: Record<string, unknown>): number | null {
  const raw = obj.created_at ?? obj.timestamp ?? obj.ts ?? obj.createdAt ?? obj.time;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function isSessionUserTurn(obj: Record<string, unknown>): boolean {
  const type = typeof obj.type === 'string' ? obj.type.toUpperCase() : '';
  const source = typeof obj.source === 'string' ? obj.source.toUpperCase() : '';
  const role = typeof obj.role === 'string' ? obj.role.toLowerCase() : '';
  if (type === 'USER_INPUT' || type === 'USER' || source === 'USER_EXPLICIT' || role === 'user') {
    return true;
  }
  // Claude Code / Codex nested envelopes
  const msg =
    obj.message && typeof obj.message === 'object' && !Array.isArray(obj.message)
      ? (obj.message as Record<string, unknown>)
      : null;
  if (msg && typeof msg.role === 'string' && msg.role.toLowerCase() === 'user') return true;
  const payload =
    obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)
      ? (obj.payload as Record<string, unknown>)
      : null;
  if (payload) {
    if (typeof payload.type === 'string' && payload.type === 'user_message') return true;
    if (typeof payload.role === 'string' && payload.role.toLowerCase() === 'user') return true;
  }
  return false;
}

function addSpanToBucketMap(
  map: Map<number, { busyMs: number; turns: number; steps: number }>,
  startTs: number,
  endTs: number,
): void {
  let cursor = Math.floor(startTs);
  const limit = Math.floor(endTs);
  while (cursor < limit) {
    const bTs = hourBucketStart(cursor);
    const chunkEnd = Math.min(limit, bTs + ACTIVITY_HOUR_MS);
    const chunkMs = chunkEnd - cursor;
    if (chunkMs > 0) {
      let cell = map.get(bTs);
      if (!cell) {
        cell = { busyMs: 0, turns: 0, steps: 0 };
        map.set(bTs, cell);
      }
      cell.busyMs += chunkMs;
    }
    cursor = chunkEnd;
  }
}

function parseSessionFileActivity(
  filePath: string,
  mtimeMs: number,
  size: number,
  maxEntries = SESSION_ACTIVITY_CACHE_MAX_ENTRIES,
): CachedSessionFileActivity {
  const cached = sessionActivityCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    // Refresh LRU recency on hit
    sessionActivityCache.delete(filePath);
    sessionActivityCache.set(filePath, cached);
    return cached;
  }
  const byBucket = new Map<number, { busyMs: number; turns: number; steps: number }>();
  try {
    const raw = readFileSync(filePath, 'utf8');
    let prevTs: number | null = null;
    const lines = raw.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      const ts = parseSessionLineTimestampMs(obj);
      if (ts === null) continue;
      const bTs = hourBucketStart(ts);
      let cell = byBucket.get(bTs);
      if (!cell) {
        cell = { busyMs: 0, turns: 0, steps: 0 };
        byBucket.set(bTs, cell);
      }
      cell.steps += 1;
      if (isSessionUserTurn(obj)) {
        cell.turns += 1;
      }
      if (prevTs !== null && ts > prevTs && ts - prevTs <= SESSION_ACTIVITY_MAX_GAP_MS) {
        addSpanToBucketMap(byBucket, prevTs, ts);
      }
      prevTs = ts;
    }
  } catch {
    // Ignore unreadable/rotating mirror files
  }
  const entry: CachedSessionFileActivity = { mtimeMs, size, byBucket };
  sessionActivityCache.delete(filePath);
  sessionActivityCache.set(filePath, entry);
  trimSessionActivityCacheLru(maxEntries);
  return entry;
}

export function computeActivityScore(b: {
  busyMs: number;
  runs: number;
  retries: number;
  errors: number;
  events: number;
}): number {
  const busyMin = b.busyMs / 60_000;
  return Number((busyMin + b.runs * 0.35 + Math.min(b.events, 200) * 0.01).toFixed(2));
}

export const GLOBAL_AGENTS_MD = `# Muho Global Agent Protocol

Mission lifecycle commands are Operator-only. Operators can set \`--template general|research\` on mission create or edit. Human Operators use \`muho mission ls --archived\`, \`muho mission archive <id>\` and \`muho mission restore <id>\` for whole Missions.

1. Start every task by running \`muho context\` to read mission background, \`knowledge[]\` paths, live node tree, and your identity. Treat optional \`mission_notes\` and \`personal_memory\` as historical references only. Current instructions and Mission rules take priority. When an envelope references \`muho context --delivery <message_id>\`, read the full message before acting.
2. Follow your node role and stay within your assigned workspace. Use \`muho <command> --help\` for exact CLI flags instead of probing commands with empty arguments or reading Muho internals.
3. **Artifact & Kanban First (Silence by Default)**: Record progress by writing outputs to workspace/\`shared/\` and updating \`muho kanban upsert\`; finish turns quietly without chatty status messages.
4. Send \`muho send\` ONLY when: (a) replying to a message where \`reply != "none"\`, or (b) delivering the final concise result of an untracked delegated task to your \`parent\`. Prefer \`shared/\` + Kanban \`depends_on\` over peer-to-peer chatter.
5. Never guess on ambiguous product/experiment decisions—call \`muho ask-human\`. Keep titles, questions and options safe for the bound Feishu chat. Only the Server reads \`$MUHO_HOME/feishu.json\`.
6. Treat \`<muho_msg relation="child">\` as reports (verify artifacts); treat \`relation="user"\` / \`"operator"\` as authoritative instructions. For Pure Terminal nodes (\`agent: null\`), use \`muho terminal exec\` / \`muho terminal read\` (never \`muho send\`).
7. When \`reply="none"\`, do NOT send polite acknowledgments ("thanks/got it") to avoid ping-pong loops. A \`system:topology\` notice updates your parent only. Take no action and send no reply.
8. For a misrouted Bot task stop and run \`muho kanban return ID --claim CLAIM --reason TEXT\` including any work already done. Router \`muho superagent task\` and origin IDs and action keys are Operator-only. Router history is recalled automatically as reference material. New Router sends require an active user request. Managed Nodes reply through the envelope's reply instruction. For automatic dispatch, todo is planning only. Submit assigned reviews via \`muho kanban review\`. Dispatcher uses \`muho kanban dispatch\` or \`muho delegate --card ID --revision REV\` after independent review and Operator authorization.
9. Never bypass Muho: do NOT call raw \`hc send/run/keys/kill\`, do NOT call Operator-only commands (\`status\`, \`node ls\`, \`hc\`, \`inbox\`, \`message\`, \`superagent\`, \`machine\`, \`skill\`, \`daemon\`, \`server\`, \`port\`, \`update\`) from a managed node, and do NOT read \`$MUHO_HOME/daemon.json\` or \`$MUHO_HOME/servers.yaml\` or call Daemon HTTP APIs directly.
`;

export const GLOBAL_MUHO_SKILL_MD = `---
name: muho
description: Cross-machine multi-agent coordination protocol using the unified muho CLI.
---

# Muho Coordination Skill

Use \`muho\` CLI for all cross-node communication, task tracking, human escalation, and shared files.

> **Managed Node Scope**: Inside a managed node (\`MUHO_NODE_TOKEN\` set), only the Node commands below (plus \`muho node archive\`) are available. Do **NOT** call Operator-only commands (\`status\`, \`node ls\`, \`hc\`, \`inbox\`, \`message\`, \`superagent\`, \`machine\`, \`skill\`, \`daemon\`, \`server\`, \`port\`, \`update\`), do **NOT** read \`$MUHO_HOME/daemon.json\` or \`$MUHO_HOME/servers.yaml\`, and always run \`muho context\` first (and \`muho <cmd> --help\` for full flags).

## Core Commands
- **Mission templates (Operator only)**: Use \`--template general|research\` with \`muho mission create\` or \`muho mission edit\`. Creation defaults to general. With \`--from-file\`, set \`mission.template\` in YAML.
- **Mission archives (Operator only)**: \`muho mission ls --archived\` lists archived Missions. Human Operators can use \`muho mission archive <id>\` and \`muho mission restore <id>\`. Archiving preserves nodes and running terminals while pausing scheduling and automatic recovery.
- **Context (Run First)**: \`muho context\` — inspect Mission background, \`knowledge[]\` paths, global model catalog (\`models\`), live node tree, \`effective_workspace_path\`, and your identity.
- **Models**: \`muho models ls\` — view global model profiles (\`client + model + effort + description\`) inheriting user's native provider.
- **Bot assignments**: Report results and evidence in your final response and mark the card review. Stop on a misroute and run \`muho kanban return ID --claim CLAIM --reason TEXT\` with any changes already made.
- **Router only**: Use \`muho superagent task list\` to inspect and \`muho superagent task route|context|verify|progress|cancel -\` with JSON for explicit assignments and acceptance. Use entryId, goal, acceptance and missionId or project for route. In the SuperAgent terminal, pass \`--origin-entry-id <entry_id>\` per active user input on \`muho send\`. History recall is automatic. Only use \`muho superagent rotate --summary\` to append an explicit note and switch sessions while idle. During settlement callbacks verify and report without issuing a new send. Reuse \`--idempotency-key <key>\` for retries of the same action or Operator \`muho superagent send\` input.
- **Send Message (Agent Nodes Only — Use Sparingly)**: \`muho send <to_node> "<msg>"\` (use \`-\` for stdin, \`--expects-reply\` only when you genuinely require an answer, \`--urgent\` only for critical steer). Prefer \`shared/\` artifacts + \`muho kanban upsert\` over chatty peer messages. Only targets Agent nodes (\`agent !== null\`) — **never** use \`muho send\` for Pure Terminal nodes (\`agent: null\`); use \`muho terminal exec\` instead.
- **Ask Human**: \`muho ask-human --title "..." --question "..." [--summary "..."] [--option "..."]\` — escalates decisions straight to Live Attention / Priority Inbox. The Server may relay titles, questions and options to the originating Feishu chat. Omit secrets and traces. Only the Server reads \`$MUHO_HOME/feishu.json\`.
- **Delegate**: \`muho delegate <id> --machine <m> --workspace <path> --role "..." --task - [--client codex|claude|agy|pi|opencode|kimi|omp|mcode] [--model <m>] [--effort <lvl>] [--worktree] [--node-role normal|review] [--lifecycle ephemeral|normal]\` — spawns a managed child agent node.
- **Pure Terminal**: \`muho spawn-terminal <id> [--machine <m>] [--workspace <path>|--inherit-workspace] [--cmd "..."] [--replace]\` — spawns a managed Pure Terminal child node (\`agent: null\`); \`--cmd\` is persisted in \`mission.yaml\` for future restarts. Pass \`--workspace <path>\` when launching in a target repo (e.g. from \`dispatcher\`); pass \`--inherit-workspace\` only to share your own cwd. By default a managed node may only spawn/delegate on its own machine (\`permissions.spawn_machines: "self"\`); cross-machine spawns require Operator-granted machine permissions.
- **Terminal Control**: \`muho terminal read <node_id> [--lines 80]\` / \`muho terminal exec <node_id> "<cmd>"\` (or \`-\` for stdin) / \`muho terminal restart <node_id> [--cmd "..."] [--workspace <path>]\` / \`muho terminal rm <node_id>\` — inspect live stdout/stderr, run raw shell commands directly in any Pure Terminal node in the Mission (without XML message envelopes; avoid bare \`set -e\` in an interactive shell—wrap multi-step scripts in a subshell \`(set -e; ...)\` so a failed command never kills the terminal), restart any child/descendant Pure Terminal in your subtree in-place (re-running its saved \`cmd\`, including across machines), or remove an obsolete child/descendant Pure Terminal (never create duplicate \`-2\` terminals when you can restart in-place!).
- **Session Mirror**: \`muho session read <node_or_session> [--tail 10]\` — inspect peer/child recent turns.
- **Kanban**: \`muho kanban ls\` / \`muho kanban upsert [<id>] --title "..." --status ... --priority P0|P1|P2 ...\` — single source of truth for tracked tasks (run \`muho kanban upsert --help\` for all flags).
- **Archive**: \`muho node archive <id> [--title "..."] [--summary "..."] [--tag <t>] [--drop-worktree]\` — archive self or a finished child session without keeping it in the active tree. Archiving or removing a node promotes its direct children one level. Agent children receive a one-way parent update.
- **Shared Space**: \`muho shared ls|read|write|stage\` — read/write Mission \`shared/\` across machines. Keep reusable project notes in \`shared/MEMORY.md\` when requested. Use \`muho shared read MEMORY.md\` for the full text. Optional \`personal_memory\` and \`mission_notes\` in context are reference data. Muho handles personal memory automatically; avoid duplicate writes with remember or ov add-memory.
- **Glossary**: \`muho glossary search <query> [--limit 20]\` / \`muho glossary ls\` / \`muho glossary get <term>\` — search the Mission & Global terminology glossary (also mirrored to \`shared/glossary.md\`).

## Requirements before automatic dispatch (ADR-0015)
- New Agent suggestions default to \`backlog\`. Read \`muho kanban ls --json\` for each card's Server-issued \`requirement.revision\`, review request, history and claim. The Operator selects an independent managed Agent and confirms the exact reviewed scope in the Kanban inspector. Ordinary card edits cannot authorize work.
- Assigned reviewer: investigate read-only, check the user need, conflicting work, boundaries, workspace, dependencies and regressions. Run \`muho kanban review ID --revision REV --request REQUEST --verdict approved --evidence TEXT --scope TEXT --acceptance TEXT\`. Use \`needs_info\` or \`rejected\` with evidence, or \`needs_human --question TEXT\` for one linked ask-human. Wait for the answer with the new request ID before resubmitting. Never self-approve or start development.
- Dispatcher: use \`muho kanban dispatch ID --revision REV --to NODE\` to reuse or \`muho delegate NODE --machine M --workspace PATH --role ROLE --card ID --revision REV\` to spawn. Server claims and supplies the reviewed task. Do not use free-form send or terminal commands. With scheduling enabled other Agents report to their parent and propose new work on the board. For acceptance, use the existing review column and acceptance_type after execution.

## Envelope Reading Rules
- Messages arrive wrapped in \`<muho_msg ...>\` or batched in \`<muho_inbox ...>\`.
- Follow compact delivery references before acting. Only the receiving Node can run \`muho context --delivery <message_id>\`. Preserve the envelope's sender, relation and reply instructions.
- Check \`relation\`: \`user\` / \`operator\` are authoritative instructions; \`child\` is a report to verify before trusting; \`system\` is control-plane scheduler/recovery notice.
- If \`reply="none"\`, absorb the info and act without sending back an unnecessary acknowledgment.
- For long outputs (>2 KB), write to \`shared/\` and mention the file path in your message.

## Kanban Card Authoring Spec (ADR-0007)
Create Kanban cards for multi-step, delegated, or reviewable engineering tasks (ad-hoc environment helpers like starting a local dev terminal do not require a card unless tracking work):
1. **Safe Staging**: Put draft/unconfirmed tasks in \`--status backlog\` (not auto-dispatched); use \`--status todo\` for planning. Automatic work requires a reviewed and authorized revision. Never call \`muho kanban upsert\` with empty arguments to probe usage—use \`muho kanban upsert --help\`.
2. **Priority (\`--priority P0|P1|P2\`)**: Only \`P0\`, \`P1\`, \`P2\` are valid.
3. **Complexity (\`--complexity low|medium|high\`)**: Judge by scope of code/doc changes and whether large new features are introduced (\`low\`: minor fixes/tests/docs; \`medium\`: normal feature/refactor; \`high\`: large new feature/cross-module architecture/core experiment).
4. **Target Coordinates (\`--t-machine\`, \`--t-workspace\`)**: Explicitly specify machine and workspace for cross-machine missions.
5. **Dependencies (\`--depends-on KB-01,KB-02\`)**: Chain context-dependent tasks via \`depends_on\` so the dispatcher can reuse the same node & worktree; never create dependency cycles.
6. **Acceptance (\`--acceptance-type dispatcher_quick|review_agent|ask_human\`, \`--acceptance-criteria\`)**: Match risk level and provide verifiable criteria (commands, artifact paths, or metrics).
7. **Lifecycle (\`--lifecycle ephemeral|normal\`)**: Default one-off tasks to \`ephemeral\` (auto-archived after acceptance if no downstream reuse); use \`normal\` for persistent role nodes.

## References
- **Adopting Existing Herdr / \`hc\` Tabs (Operator Mode)**: When the user wants to bring already-running Herdr Space/Tab sessions (Agent tabs or plain terminals, e.g. from a Herdr sidebar screenshot) into a Muho Mission with a specified node topology without restarting them, read [\`references/adopt-herdr-tabs.md\`](references/adopt-herdr-tabs.md).
- **Multi-Server Operations & Port Forwarding (Operator Mode)**: When the user wants to target/switch between multiple Muho Servers (\`--server <id>\`), pair or revoke client devices, forward remote Server / Execution Machine loopback ports (\`muho port listening|forward\`), or configure a headless Server, read [\`references/multi-server.md\`](references/multi-server.md).
`;

export const GLOBAL_MUHO_MULTI_SERVER_REFERENCE_MD = `# Multi-Server Operations (Operator Mode)

> **Scope**: Operator Mode only (no \`MUHO_NODE_TOKEN\`). Managed Nodes never access \`muho server\` or \`$MUHO_HOME/servers.yaml\`.

## Mental Model
- **Muho Server** = control plane (\`muho serve\` / Desktop built-in daemon) owning its own \`missions/\`, SQLite DB, and \`hc\` machines.
- **\`hc\` Machine** = execution host managed *under* a Muho Server (\`muho machine add ...\`); it does **not** need Muho Server installed.
- **Server Profile** (\`$MUHO_HOME/servers.yaml\`) = client bookmark to \`local\` or any remote Muho Server (tokens stored separately in \`$MUHO_HOME/server-credentials.json\`, mode \`0600\`).

## Common Operator Workflows
\`\`\`sh
# Inspect configured Server Profiles & current active target
muho server ls
muho server info

# Target another Server for a single command (never collides with --workspace)
muho --server <id> mission ls
muho -S <id> status -m <mission_id>

# Switch default active Server for CLI (or switch back to local)
muho server use <id>
muho server use local

# Pair a remote Muho Server via SSH tunnel (recommended, zero exposed port)
muho server add <id> --ssh-host <ssh_host> [--remote-port 3721] [--name "<label>"]

# Pair via one-time muho-pair:// URI (for Tailscale / HTTPS direct access)
# On remote Server: muho server pair --url https://<host>
muho server add <id> --pair "muho-pair://..."

# Start or install an always-on headless Muho Server on a remote host
muho serve --headless --display-name "<name>"
muho server install-service --write  # launchd, systemd or Windows logon task template

# Audit or immediately revoke a client device token (closes active WS and port forwards with 4001)
muho server token ls
muho server token revoke <token_id>

# Forward a remote Server (Layer 2) or downstream Execution Machine (Layer 3) loopback port
muho --server <id> port listening [--machine <name>]
muho --server <id> port forward <remote_port> [--local <local_port>] [--machine <name>]
\`\`\`

## Guardrails
- Always ask/confirm which Server the user means when multiple remote Servers exist and the request is ambiguous.
- Never copy or expose \`server-credentials.json\` or \`daemon.json\` tokens in messages or shared files.
`;

export const GLOBAL_MUHO_ADOPT_REFERENCE_MD = `# Adopting Existing Herdr / \`hc\` Tabs (Zero-Restart)

> **Scope**: Operator Mode only (no \`MUHO_NODE_TOKEN\`). Use this workflow when the user shares already-running Herdr Space/Tab sessions (e.g. a Herdr sidebar screenshot) and wants to attach them to a Muho Mission with a specified node topology **without quitting or restarting the live sessions**.

## Step 1 · Discover Unmanaged Live Terminals
List live terminals in the target Herdr Space (or filter by partial tab title/tag) to map screenshot titles to exact \`hc\` addresses, auto-detected Harness clients, and foreground working directories:

\`\`\`sh
muho hc ls --space <space_name> --unmanaged
muho hc ls --space <space_name> --tag <title_or_tag_substring> --unmanaged
\`\`\`

- \`detectedClient\` automatically identifies running \`codex\` / \`claude\` / \`agy\` / \`pi\` / \`opencode\` / \`kimi\` / \`omp\` / \`mcode\` sessions vs plain terminals (\`terminal\`, e.g. \`bun\` / \`uvicorn\` / \`zsh\`).
- \`effectiveCwd\` uses the foreground process \`cwd\` (the actual repo path), not the outer login shell's initial directory.

## Step 2 · Ensure Target Mission Exists
\`\`\`sh
muho mission ls
# If needed:
muho mission create <mission_id> --name "<Mission Name>" [--template general|research] [--bg "<background>"]
\`\`\`

## Step 3 · Adopt with Zero Restart

### Option A · Batch Topology Plan (Recommended for Multi-Tab Trees)
Pass a JSON array via \`--plan -\`. Parents and children can appear in any order—the Daemon validates references, rejects cycles, and applies them in topological order atomically:

\`\`\`sh
muho node adopt -m <mission_id> --plan - --bootstrap <<'EOF'
[
  { "address": "t11y", "node_id": "lead", "role": "Coordinator", "node_role": "dispatcher" },
  { "address": "t121", "node_id": "worker_a", "parent": "lead", "role": "Feature implementation" },
  { "address": "t128", "node_id": "dev_server", "parent": "worker_a", "client": "none", "desc": "Bun dev server" }
]
EOF
\`\`\`

- \`client\` defaults to \`auto\` (uses \`detectedClient\`); pass \`"client": "none"\` to force Pure Terminal, or an explicit harness name (\`codex\`, \`claude\`, \`agy\`, \`pi\`, \`opencode\`, \`kimi\`, \`omp\`, \`mcode\`).
- Omit \`--bootstrap\` if you do not want to inject an immediate notice turn (for example when adopting the currently active conversation tab).

### Option B · Single Tab
\`\`\`sh
muho node adopt <hc_address> [node_id] -m <mission_id> \\
  [--parent <parent_id>] [--client auto|codex|claude|agy|pi|opencode|kimi|omp|mcode|none] \\
  [--role "<role>"] [--node-role normal|dispatcher|review] [--workspace <path>] [--bootstrap]
\`\`\`

### Option C · Batch by Herdr Space / Tag Filter (Same Parent)
\`\`\`sh
muho node adopt --space <space_name> [--tag <q1>] [--tag <q2>] -m <mission_id> [--parent <parent_id>] [--bootstrap]
\`\`\`

## Step 4 · Post-Adoption Behavior & Topology Edits
- **Lossless & Non-Destructive**: Adoption only hot-applies \`muho.*\` + \`muho.ownership=adopted\` labels without touching Herdr \`herdr.space\` / \`herdr.tab\` / \`where\`. Removing an adopted node (\`muho node rm <id>\`) or deleting the Mission detaches cleanly while keeping original processes alive.
- **Zero-Restart Node Identity Bridging**: Because adopted Agent shells started without \`MUHO_NODE_TOKEN\`, Daemon writes \`$MUHO_HOME/node-env/<mission>/<node>.env\` (\`0600\`). Passing \`--bootstrap\` sends a non-interrupting \`<muho_msg>\` telling each adopted Agent to call \`muho --as <mission>/<node> <cmd>\` (starting with \`muho --as <mission>/<node> context\`).
- **Adjust Topology Later (Zero Restart)**:
  \`\`\`sh
  muho node edit <node_id> -m <mission_id> [--name "<display_name|none>"] [--parent <new_parent|none>] [--role "<role>"] [--desc "<desc>"]
  \`\`\`
`;

/** Previously shipped built-in hashes that are safe to auto-upgrade when unmodified by the user. */
const LEGACY_BUILTIN_AGENTS_HASHES = new Set<string>([
  '012062d01a6ce8aa3dad3cfc423a0b368690f23f08f88ed3ee95b9227d48ccaf',
  '77f87a85e4f8731e5f4783bc35d05e4d9494c1d9fb71006256bad29102a4660b',
  '0aa356c2d8469875ff55c6f42197a96c5d090548147f4708ec8fe4639e90b606',
  '3cb360e53e1b0e2d5bf23468741157eefa1525450b6fb9d912f2c333b427f3f8',
]);
const LEGACY_BUILTIN_SKILL_HASHES = new Set<string>([
  '80541c16fe5ad0c97ed5a58c53a25e68f9c008614db0562d725b23a30ebdf141',
  'ec22399c5b4f12e5bfac10a1fd9e0ed9d0b878031323aaf2df1a61d0732a8a5c',
  '446a42f0477743d423221309828727537f200769497d8ea4836d675ebcfe8e48',
  '20ada34327ce1989649ecc5a3897bf97d06903f6a3c10b2b32369752b496e717',
  '09bae7ed51ece1d7d2def9454e2e8f6c9d78485bfcf7ffc1e1a6b071784380fd',
  'a16f0f58c4fb4b0bcffba044bb83c7feecfa42fd40e3b8f67883bde14967e136',
  '2ab1cbb42587f1cbd64df4c4ce7351bf3e3fbbd1fbca305a2503b37721d2c7b9',
  '577fe29044abb9cbc626673a36832d23e064a61afbf2beb1de2ec1b3331c949c',
  '42f1d1594d503611861d0638de8ce4cb1f04ddda1f878f876bf08dcedbf831a7',
]);

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export function writeAtomicFile(
  filePath: string,
  content: string | Uint8Array,
  options?: { mode?: number },
): string {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmpPath, content, options?.mode ? { mode: options.mode } : undefined);
    if (options?.mode !== undefined) {
      chmodSync(tmpPath, options.mode);
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort temp cleanup
    }
    throw err;
  }
  return sha256Hex(content);
}

export interface AppendEventInput {
  missionId: string;
  actorNode: string;
  targetNode?: string | null;
  kind: string;
  payload: Record<string, unknown>;
}

/**
 * Manages the `$MUHO_HOME` directory tree, SQLite index synchronization, AST-preserving
 * `mission.yaml` updates (with `lastWrittenHash` loop guard), and dual-write audit ledger.
 */
export class MissionStore {
  readonly muhoHome: string;
  readonly db: MuhoDb;
  private readonly lastWrittenHashes = new Map<string, string>();

  constructor(options: { muhoHome: string; db: MuhoDb }) {
    this.muhoHome = resolve(options.muhoHome);
    this.db = options.db;
    this.ensureHomeLayout();
  }

  ensureHomeLayout(): void {
    mkdirSync(join(this.muhoHome, 'missions'), { recursive: true });
    mkdirSync(join(this.muhoHome, 'archives'), { recursive: true });
    mkdirSync(join(this.muhoHome, '.trash'), { recursive: true });
    mkdirSync(join(this.muhoHome, 'bin'), { recursive: true });
    mkdirSync(join(this.muhoHome, 'skills', 'muho', 'references'), { recursive: true });

    const syncMetaPath = join(this.muhoHome, '.builtin-sync.json');
    let prevSync: {
      agentsSha256?: string;
      skillSha256?: string;
      adoptRefSha256?: string;
      multiServerRefSha256?: string;
    } = {};
    if (existsSync(syncMetaPath)) {
      try {
        prevSync = JSON.parse(readFileSync(syncMetaPath, 'utf8')) as {
          agentsSha256?: string;
          skillSha256?: string;
          adoptRefSha256?: string;
          multiServerRefSha256?: string;
        };
      } catch {
        prevSync = {};
      }
    }

    const nextSync = { ...prevSync };
    let metaDirty = false;

    const globalAgentsPath = join(this.muhoHome, 'AGENTS.md');
    const desiredAgentsHash = sha256Hex(GLOBAL_AGENTS_MD);
    if (!existsSync(globalAgentsPath)) {
      writeAtomicFile(globalAgentsPath, GLOBAL_AGENTS_MD);
      nextSync.agentsSha256 = desiredAgentsHash;
      metaDirty = true;
    } else {
      const currentHash = sha256Hex(readFileSync(globalAgentsPath, 'utf8'));
      const isUnmodifiedBuiltin =
        currentHash === prevSync.agentsSha256 || LEGACY_BUILTIN_AGENTS_HASHES.has(currentHash);
      if (isUnmodifiedBuiltin && currentHash !== desiredAgentsHash) {
        writeAtomicFile(globalAgentsPath, GLOBAL_AGENTS_MD);
        nextSync.agentsSha256 = desiredAgentsHash;
        metaDirty = true;
      } else if (currentHash === desiredAgentsHash && prevSync.agentsSha256 !== desiredAgentsHash) {
        nextSync.agentsSha256 = desiredAgentsHash;
        metaDirty = true;
      }
    }

    const skillPath = join(this.muhoHome, 'skills', 'muho', 'SKILL.md');
    const desiredSkillHash = sha256Hex(GLOBAL_MUHO_SKILL_MD);
    if (!existsSync(skillPath)) {
      writeAtomicFile(skillPath, GLOBAL_MUHO_SKILL_MD);
      nextSync.skillSha256 = desiredSkillHash;
      metaDirty = true;
    } else {
      const currentHash = sha256Hex(readFileSync(skillPath, 'utf8'));
      const isUnmodifiedBuiltin =
        currentHash === prevSync.skillSha256 || LEGACY_BUILTIN_SKILL_HASHES.has(currentHash);
      if (isUnmodifiedBuiltin && currentHash !== desiredSkillHash) {
        writeAtomicFile(skillPath, GLOBAL_MUHO_SKILL_MD);
        nextSync.skillSha256 = desiredSkillHash;
        metaDirty = true;
      } else if (currentHash === desiredSkillHash && prevSync.skillSha256 !== desiredSkillHash) {
        nextSync.skillSha256 = desiredSkillHash;
        metaDirty = true;
      }
    }

    const adoptRefPath = join(this.muhoHome, 'skills', 'muho', 'references', 'adopt-herdr-tabs.md');
    const desiredAdoptRefHash = sha256Hex(GLOBAL_MUHO_ADOPT_REFERENCE_MD);
    if (!existsSync(adoptRefPath)) {
      writeAtomicFile(adoptRefPath, GLOBAL_MUHO_ADOPT_REFERENCE_MD);
      nextSync.adoptRefSha256 = desiredAdoptRefHash;
      metaDirty = true;
    } else {
      const currentHash = sha256Hex(readFileSync(adoptRefPath, 'utf8'));
      const isUnmodifiedBuiltin = currentHash === prevSync.adoptRefSha256;
      if (isUnmodifiedBuiltin && currentHash !== desiredAdoptRefHash) {
        writeAtomicFile(adoptRefPath, GLOBAL_MUHO_ADOPT_REFERENCE_MD);
        nextSync.adoptRefSha256 = desiredAdoptRefHash;
        metaDirty = true;
      } else if (
        currentHash === desiredAdoptRefHash &&
        prevSync.adoptRefSha256 !== desiredAdoptRefHash
      ) {
        nextSync.adoptRefSha256 = desiredAdoptRefHash;
        metaDirty = true;
      }
    }

    const multiServerRefPath = join(
      this.muhoHome,
      'skills',
      'muho',
      'references',
      'multi-server.md',
    );
    const desiredMultiServerRefHash = sha256Hex(GLOBAL_MUHO_MULTI_SERVER_REFERENCE_MD);
    if (!existsSync(multiServerRefPath)) {
      writeAtomicFile(multiServerRefPath, GLOBAL_MUHO_MULTI_SERVER_REFERENCE_MD);
      nextSync.multiServerRefSha256 = desiredMultiServerRefHash;
      metaDirty = true;
    } else {
      const currentHash = sha256Hex(readFileSync(multiServerRefPath, 'utf8'));
      const isUnmodifiedBuiltin = currentHash === prevSync.multiServerRefSha256;
      if (isUnmodifiedBuiltin && currentHash !== desiredMultiServerRefHash) {
        writeAtomicFile(multiServerRefPath, GLOBAL_MUHO_MULTI_SERVER_REFERENCE_MD);
        nextSync.multiServerRefSha256 = desiredMultiServerRefHash;
        metaDirty = true;
      } else if (
        currentHash === desiredMultiServerRefHash &&
        prevSync.multiServerRefSha256 !== desiredMultiServerRefHash
      ) {
        nextSync.multiServerRefSha256 = desiredMultiServerRefHash;
        metaDirty = true;
      }
    }

    if (metaDirty) {
      writeAtomicFile(syncMetaPath, `${JSON.stringify(nextSync, null, 2)}\n`);
    }
  }

  globalAgentsMdPath(): string {
    return join(this.muhoHome, 'AGENTS.md');
  }

  globalSkillMdPath(): string {
    return join(this.muhoHome, 'skills', 'muho', 'SKILL.md');
  }

  globalArchivesDir(): string {
    return join(this.muhoHome, 'archives');
  }

  readGlobalAgentsMd(): string {
    const p = this.globalAgentsMdPath();
    return existsSync(p) ? readFileSync(p, 'utf8') : GLOBAL_AGENTS_MD;
  }

  writeGlobalAgentsMd(content: string): string {
    const p = this.globalAgentsMdPath();
    const hash = writeAtomicFile(p, content);
    this.recordWrittenHash(p, hash);
    return hash;
  }

  readGlobalSkillMd(): string {
    const p = this.globalSkillMdPath();
    return existsSync(p) ? readFileSync(p, 'utf8') : GLOBAL_MUHO_SKILL_MD;
  }

  writeGlobalSkillMd(content: string): string {
    const p = this.globalSkillMdPath();
    const hash = writeAtomicFile(p, content);
    this.recordWrittenHash(p, hash);
    return hash;
  }

  missionRoot(missionId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(missionId)) {
      throw new Error(`Invalid mission ID: "${missionId}"`);
    }
    return join(this.muhoHome, 'missions', missionId);
  }

  missionYamlPath(missionId: string): string {
    return join(this.missionRoot(missionId), 'mission.yaml');
  }

  missionAgentsMdPath(missionId: string): string {
    return join(this.missionRoot(missionId), 'AGENTS.md');
  }

  missionEventsJsonlPath(missionId: string): string {
    return join(this.missionRoot(missionId), 'events.jsonl');
  }

  missionSessionsDir(missionId: string): string {
    return join(this.missionRoot(missionId), 'sessions');
  }

  missionSharedDir(missionId: string): string {
    return join(this.missionRoot(missionId), 'shared');
  }

  getLastWrittenHash(filePath: string): string | undefined {
    return this.lastWrittenHashes.get(resolve(filePath));
  }

  recordWrittenHash(filePath: string, hash: string): void {
    this.lastWrittenHashes.set(resolve(filePath), hash);
  }

  isSelfWrite(filePath: string, content: string | Uint8Array): boolean {
    const prev = this.lastWrittenHashes.get(resolve(filePath));
    return prev !== undefined && prev === sha256Hex(content);
  }

  /** Creates a Mission directory tree, writes `mission.yaml`, and registers it in SQLite. */
  createMission(
    missionFile: MissionFileInput,
    options?: { rawYaml?: string; agentsMd?: string },
  ): {
    mission: MissionFile;
    rootPath: string;
  } {
    const normalized = options?.rawYaml ? null : MissionFileSchema.parse(missionFile);
    const yamlText = options?.rawYaml ?? stringify(normalized);
    const parsed = parseMissionYaml(yamlText);
    const id = parsed.mission.id;
    if (this.getMissionRow(id)?.archivedAt != null) {
      throw new Error(`Mission "${id}" is archived. Restore it before reusing this ID.`);
    }
    const rootPath = this.missionRoot(id);
    mkdirSync(join(rootPath, 'skills'), { recursive: true });
    mkdirSync(join(rootPath, 'sessions'), { recursive: true });
    mkdirSync(join(rootPath, 'shared', 'kanban', 'cards'), { recursive: true });

    const yamlPath = this.missionYamlPath(id);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, yamlText));

    const agentsPath = this.missionAgentsMdPath(id);
    if (!existsSync(agentsPath) || options?.agentsMd !== undefined) {
      const agentsContent =
        options?.agentsMd ??
        `# ${parsed.mission.name} — Mission Rules\n\n${parsed.mission.background || 'Add mission-specific guidelines and learned constraints here.'}\n`;
      this.recordWrittenHash(agentsPath, writeAtomicFile(agentsPath, agentsContent));
    }

    const now = Date.now();
    this.db
      .insert(schema.missions)
      .values({
        id,
        name: parsed.mission.name,
        template: parsed.mission.template,
        rootPath,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.missions.id,
        set: {
          name: parsed.mission.name,
          template: parsed.mission.template,
          rootPath,
          updatedAt: now,
        },
      })
      .run();

    this.syncNodesToDb(id, parsed.nodes);
    return { mission: parsed, rootPath };
  }

  readMissionYaml(missionId: string): MissionFile {
    const raw = readFileSync(this.missionYamlPath(missionId), 'utf8');
    return parseMissionYaml(raw);
  }

  listMissions() {
    return this.db.select().from(schema.missions).all();
  }

  listVisibleMissions() {
    return this.db.select().from(schema.missions).where(isNull(schema.missions.archivedAt)).all();
  }

  listArchivedMissions() {
    const { missions, nodes } = schema;
    return this.db
      .select({
        id: missions.id,
        name: missions.name,
        archivedAt: missions.archivedAt,
        nodeCount: count(nodes.id),
      })
      .from(missions)
      .leftJoin(nodes, eq(nodes.missionId, missions.id))
      .where(isNotNull(missions.archivedAt))
      .groupBy(missions.id)
      .orderBy(desc(missions.archivedAt), missions.id)
      .all();
  }

  isMissionActive(missionId: string) {
    const row = this.getMissionRow(missionId);
    return row?.status === 'active' && row.archivedAt === null;
  }

  // Preserve the active/paused setting and the entire node tree in place.
  setMissionArchived(missionId: string, archived: boolean, actorNode: string) {
    const row = archived ? this.getMissionRow(missionId) : undefined;
    if (row?.template === 'research' && row.archivedAt === null) {
      const binding = this.readMissionYaml(missionId).mission.overleaf;
      if (binding && binding.state !== 'paused') {
        this.updateMissionMeta(missionId, {
          overleaf: pauseOverleaf(binding, 'Mission archived. Verify the binding after restore.'),
        }, actorNode);
      }
    }
    const now = Date.now();
    const { missions } = schema;
    const changed = this.db
      .update(missions)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(and(
        eq(missions.id, missionId),
        archived ? isNull(missions.archivedAt) : isNotNull(missions.archivedAt),
      ))
      .returning()
      .get();
    if (changed) {
      this.appendEvent({
        missionId,
        actorNode,
        kind: archived ? 'mission.archived' : 'mission.restored',
        payload: { name: changed.name, archivedAt: changed.archivedAt },
      });
    }
    return changed;
  }

  getMissionRow(missionId: string) {
    return this.db.select().from(schema.missions).where(eq(schema.missions.id, missionId)).get();
  }

  listNodeRows(missionId: string) {
    return this.db.select().from(schema.nodes).where(eq(schema.nodes.missionId, missionId)).all();
  }

  listAllNodeRows() {
    return this.db.select().from(schema.nodes).all();
  }

  /**
   * Finds any node (across ALL missions) that already owns `sessionId` on the same machine,
   * excluding `(excludeMissionId, excludeNodeId)` when provided.
   */
  findSessionOwner(
    sessionId: string,
    options?: { machine?: string; excludeMissionId?: string; excludeNodeId?: string },
  ) {
    const trimmed = sessionId.trim();
    if (!trimmed) return null;
    const rows = this.db
      .select()
      .from(schema.nodes)
      .where(eq(schema.nodes.sessionId, trimmed))
      .all();
    for (const row of rows) {
      if (options?.machine && row.hcMachine !== options.machine) continue;
      if (
        options?.excludeMissionId &&
        options?.excludeNodeId &&
        row.missionId === options.excludeMissionId &&
        row.id === options.excludeNodeId
      ) {
        continue;
      }
      return row;
    }
    return null;
  }

  getNodeRow(missionId: string, nodeId: string) {
    return this.db
      .select()
      .from(schema.nodes)
      .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, nodeId)))
      .get();
  }

  /** Syncs declared nodes from `mission.yaml` into SQLite while preserving runtime fields. */
  syncNodesToDb(missionId: string, nodes: NodeConfig[]): void {
    const existingRows = new Map(this.listNodeRows(missionId).map((r) => [r.id, r]));
    const desiredIds = new Set(nodes.map((n) => n.id));

    for (const node of nodes) {
      const prev = existingRows.get(node.id);
      const effectiveWorkspacePath =
        prev && !nodeWorkspaceChanged(prev, node)
          ? (prev.effectiveWorkspacePath ?? node.workspace.path)
          : node.workspace.path;
      const hcAddress = node.hc.address ?? prev?.hcAddress ?? null;
      const clientChanged = Boolean(
        prev?.client && node.agent?.client && prev.client !== node.agent.client,
      );
      const sessionId = !node.agent || clientChanged
        ? (node.agent?.session_id ?? null)
        : prev?.sessionYamlPending ? prev.sessionId : (node.agent.session_id ?? prev?.sessionId ?? null);
      const bindingChanged = !!prev && (
        prev.client !== (node.agent?.client ?? null) ||
        prev.hcMachine !== node.hc.machine || prev.sessionId !== sessionId
      );
      const rolloutPath = bindingChanged ? null : (prev?.rolloutPath ?? null);
      const harnessVersion = clientChanged ? null : (prev?.harnessVersion ?? null);
      const nodeName = node.name?.trim() || null;
      this.db
        .insert(schema.nodes)
        .values({
          id: node.id,
          missionId,
          name: nodeName,
          parentId: node.parent,
          description: node.description,
          hcMachine: node.hc.machine,
          hcSpace: node.hc.space,
          hcTag: node.hc.tag,
          hcAddress,
          workspacePath: node.workspace.path,
          effectiveWorkspacePath,
          isolation: node.workspace.isolation,
          inheritFrom: node.workspace.inherit_from ?? null,
          client: node.agent?.client ?? null,
          configJson: node.agent ? JSON.stringify(node.agent) : null,
          sessionId,
          rolloutPath,
          harnessVersion,
          reconcileState: prev?.reconcileState ?? 'missing',
          hcStatus: prev?.hcStatus ?? null,
          lastTurn: prev?.lastTurn ?? 0,
          baseTreeRef: prev?.baseTreeRef ?? null,
          lastTurnTreeRef: prev?.lastTurnTreeRef ?? null,
          nodeRole: node.node_role ?? prev?.nodeRole ?? 'normal',
          lifecycle: node.lifecycle ?? prev?.lifecycle ?? 'normal',
          ownership: node.ownership ?? prev?.ownership ?? 'managed',
          interruptReason: prev?.interruptReason ?? null,
          interruptedAt: prev?.interruptedAt ?? null,
          autoResumeAttempts: prev?.autoResumeAttempts ?? 0,
          permissionsJson: node.permissions ? JSON.stringify(node.permissions) : null,
          tokenGeneration: prev?.tokenGeneration ?? 1,
        })
        .onConflictDoUpdate({
          target: [schema.nodes.missionId, schema.nodes.id],
          set: {
            name: nodeName,
            parentId: node.parent,
            description: node.description,
            hcMachine: node.hc.machine,
            hcSpace: node.hc.space,
            hcTag: node.hc.tag,
            hcAddress,
            workspacePath: node.workspace.path,
            effectiveWorkspacePath,
            isolation: node.workspace.isolation,
            inheritFrom: node.workspace.inherit_from ?? null,
            client: node.agent?.client ?? null,
            configJson: node.agent ? JSON.stringify(node.agent) : null,
            sessionId,
            rolloutPath,
            ...(bindingChanged && prev ? {
              idleReleasedAt: null,
              bindingVersion: prev.bindingVersion + 1,
              sessionBindingState: null,
              sessionLaunchId: randomBytes(16).toString('hex'),
              sessionSequence: 0,
              sessionYamlPending: false,
            } : {}),
            harnessVersion,
            nodeRole: node.node_role ?? prev?.nodeRole ?? 'normal',
            lifecycle: node.lifecycle ?? prev?.lifecycle ?? 'normal',
            ownership: node.ownership ?? prev?.ownership ?? 'managed',
            permissionsJson: node.permissions ? JSON.stringify(node.permissions) : null,
          },
        })
        .run();
    }

    for (const prevId of existingRows.keys()) {
      if (!desiredIds.has(prevId)) {
        this.db.delete(schema.sessionMirrors).where(and(
          eq(schema.sessionMirrors.missionId, missionId), eq(schema.sessionMirrors.nodeId, prevId),
        )).run();
        this.db
          .delete(schema.nodes)
          .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, prevId)))
          .run();
      }
    }
  }

  /** Project only the latest committed ID. A failed write stays pending for retry. */
  projectSessionId(missionId: string, nodeId: string): void {
    const row = this.getNodeRow(missionId, nodeId);
    if (!row?.sessionYamlPending) return;
    const path = this.missionYamlPath(missionId);
    const current = readFileSync(path, 'utf8');
    parseMissionYaml(current);
    const next = patchNodeRuntimeInYaml(current, nodeId, { sessionId: row.sessionId });
    if (current !== next) this.recordWrittenHash(path, writeAtomicFile(path, next));
    this.db.update(schema.nodes).set({ sessionYamlPending: false }).where(and(
      eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, nodeId),
      eq(schema.nodes.bindingVersion, row.bindingVersion),
    )).run();
  }

  /** AST-preserving patch of runtime fields (`hc.address` / `agent.session_id`) to mission.yaml & SQLite. */
  patchNodeRuntime(
    missionId: string,
    nodeId: string,
    patch: {
      address?: string | null;
      sessionId?: string | null;
      deferSessionYaml?: boolean;
      rolloutPath?: string | null;
      effectiveWorkspacePath?: string | null;
      reconcileState?: string;
      idleReleasedAt?: number | null;
      hcStatus?: string | null;
      lastTurn?: number;
      baseTreeRef?: string | null;
      lastTurnTreeRef?: string | null;
      nodeRole?: string;
      lifecycle?: string;
      interruptReason?: string | null;
      interruptedAt?: number | null;
      autoResumeAttempts?: number;
      harnessVersion?: string | null;
      completionId?: string | null;
      seenCompletionId?: string | null;
      /** Atomic completion transition evaluated against the latest committed DB row. */
      completionIntent?: CompletionIntent;
    },
  ): { completionId: string | null; seenCompletionId: string | null } | null {
    const yamlPath = this.missionYamlPath(missionId);
    if (existsSync(yamlPath) && (patch.address !== undefined || (patch.sessionId !== undefined && !patch.deferSessionYaml))) {
      const current = readFileSync(yamlPath, 'utf8');
      const updated = patchNodeRuntimeInYaml(current, nodeId, {
        address: patch.address,
        sessionId: patch.deferSessionYaml ? undefined : patch.sessionId,
      });
      this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updated));
    }

    const dbSet: Record<string, unknown> = {};
    if (patch.address !== undefined) dbSet.hcAddress = patch.address;
    if (patch.sessionId !== undefined) {
      dbSet.sessionId = patch.sessionId;
      dbSet.sessionYamlPending = patch.deferSessionYaml ?? false;
      dbSet.configJson = sql`CASE WHEN json_valid(${schema.nodes.configJson})
        THEN json_set(${schema.nodes.configJson}, '$.session_id', ${patch.sessionId})
        ELSE ${schema.nodes.configJson} END`;
    }
    if (patch.rolloutPath !== undefined) dbSet.rolloutPath = patch.rolloutPath;
    if (patch.effectiveWorkspacePath !== undefined) {
      dbSet.effectiveWorkspacePath = patch.effectiveWorkspacePath;
    }
    if (patch.reconcileState !== undefined) dbSet.reconcileState = patch.reconcileState;
    if (patch.reconcileState === 'synced') dbSet.idleReleasedAt = null;
    if (patch.idleReleasedAt !== undefined) dbSet.idleReleasedAt = patch.idleReleasedAt;
    if (patch.hcStatus !== undefined) dbSet.hcStatus = patch.hcStatus;
    if (patch.lastTurn !== undefined) dbSet.lastTurn = patch.lastTurn;
    if (patch.baseTreeRef !== undefined) dbSet.baseTreeRef = patch.baseTreeRef;
    if (patch.lastTurnTreeRef !== undefined) dbSet.lastTurnTreeRef = patch.lastTurnTreeRef;
    if (patch.nodeRole !== undefined) dbSet.nodeRole = patch.nodeRole;
    if (patch.lifecycle !== undefined) dbSet.lifecycle = patch.lifecycle;
    if (patch.interruptReason !== undefined) dbSet.interruptReason = patch.interruptReason;
    if (patch.interruptedAt !== undefined) dbSet.interruptedAt = patch.interruptedAt;
    if (patch.autoResumeAttempts !== undefined) dbSet.autoResumeAttempts = patch.autoResumeAttempts;
    if (patch.harnessVersion !== undefined) dbSet.harnessVersion = patch.harnessVersion;
    if (patch.completionId !== undefined) dbSet.completionId = patch.completionId;
    if (patch.seenCompletionId !== undefined) dbSet.seenCompletionId = patch.seenCompletionId;

    if (patch.completionIntent && patch.completionIntent.type !== 'keep') {
      if (patch.completionIntent.type === 'clear') {
        dbSet.completionId = null;
        dbSet.seenCompletionId = null;
      } else if (patch.completionIntent.type === 'rotate') {
        // Explicit rotation (e.g. cache-miss `working` followed by `done`): always mint fresh ID.
        dbSet.completionId = newCompletionId();
        dbSet.seenCompletionId = null;
      } else if (patch.completionIntent.type === 'mint') {
        // Re-check latest committed row so an async probe never replaces an already-minted ID
        // or clobbers a concurrent seen_completion_id.
        const latest = this.getNodeRow(missionId, nodeId);
        if (latest && latest.completionId === null) {
          dbSet.completionId = newCompletionId();
          dbSet.seenCompletionId = null;
        }
      }
    }

    if (Object.keys(dbSet).length > 0) {
      const updated = this.db
        .update(schema.nodes)
        .set(dbSet)
        .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, nodeId)))
        .returning({
          completionId: schema.nodes.completionId,
          seenCompletionId: schema.nodes.seenCompletionId,
        })
        .get();
      return updated ?? null;
    }
    const existing = this.getNodeRow(missionId, nodeId);
    return existing
      ? { completionId: existing.completionId ?? null, seenCompletionId: existing.seenCompletionId ?? null }
      : null;
  }

  /**
   * Atomically acknowledges a specific node completion ID.
   * Rejects stale/cross-generation IDs with zero DB mutations and reports idempotent duplicates cleanly.
   */
  markNodeCompletionSeen(
    missionId: string,
    nodeId: string,
    completionId: string,
  ):
    | { outcome: 'updated'; completionId: string; seenCompletionId: string }
    | { outcome: 'already_seen'; completionId: string; seenCompletionId: string }
    | { outcome: 'stale'; completionId: string | null; seenCompletionId: string | null }
    | { outcome: 'not_found' } {
    const updated = this.db
      .update(schema.nodes)
      .set({ seenCompletionId: completionId })
      .where(
        and(
          eq(schema.nodes.missionId, missionId),
          eq(schema.nodes.id, nodeId),
          eq(schema.nodes.completionId, completionId),
          or(isNull(schema.nodes.seenCompletionId), ne(schema.nodes.seenCompletionId, completionId)),
        ),
      )
      .returning({
        completionId: schema.nodes.completionId,
        seenCompletionId: schema.nodes.seenCompletionId,
      })
      .get();

    if (updated && updated.completionId && updated.seenCompletionId) {
      return {
        outcome: 'updated',
        completionId: updated.completionId,
        seenCompletionId: updated.seenCompletionId,
      };
    }

    const row = this.getNodeRow(missionId, nodeId);
    if (!row) return { outcome: 'not_found' };
    if (row.completionId === completionId && row.seenCompletionId === completionId) {
      return {
        outcome: 'already_seen',
        completionId: row.completionId,
        seenCompletionId: row.seenCompletionId,
      };
    }
    return {
      outcome: 'stale',
      completionId: row.completionId ?? null,
      seenCompletionId: row.seenCompletionId ?? null,
    };
  }

  /** Rotates the node's token generation counter in SQLite to revoke previously issued node tokens. */
  rotateNodeTokenGeneration(missionId: string, nodeId: string): number {
    const existing = this.getNodeRow(missionId, nodeId);
    const nextGen = (existing?.tokenGeneration ?? 1) + 1;
    if (existing) {
      this.db
        .update(schema.nodes)
        .set({ tokenGeneration: nextGen })
        .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, nodeId)))
        .run();
    }
    return nextGen;
  }

  /** Appends a new Node to `mission.yaml` (preserving existing comments) and syncs SQLite. */
  addNodeToMission(missionId: string, node: NodeConfig): MissionFile {
    if (this.getMissionRow(missionId)?.archivedAt != null) {
      throw new Error(`Restore archived Mission "${missionId}" before adding nodes`);
    }
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    const parsedBefore = parseMissionYaml(current);
    if (parsedBefore.nodes.some((n) => n.id === node.id)) {
      throw new Error(`Node "${node.id}" already exists in mission "${missionId}"`);
    }
    if (node.parent && !parsedBefore.nodes.some((n) => n.id === node.parent)) {
      throw new Error(`Parent node "${node.parent}" not found in mission "${missionId}"`);
    }

    const doc = parseDocument(current);
    const nodesSeq = doc.get('nodes') as { add?: (v: unknown) => void } | undefined;
    if (!nodesSeq || typeof nodesSeq.add !== 'function') {
      doc.set('nodes', [node]);
    } else {
      nodesSeq.add(doc.createNode(node));
    }

    const updatedYaml = doc.toString();
    const parsedAfter = parseMissionYaml(updatedYaml);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));
    this.syncNodesToDb(missionId, parsedAfter.nodes);
    return parsedAfter;
  }

  /** Updates an existing Node in `mission.yaml` (preserving comments) and syncs SQLite. */
  updateNodeInMission(
    missionId: string,
    nodeId: string,
    patch: {
      name?: string | null;
      description?: string;
      parent?: string | null;
      hc?: Partial<Pick<NodeConfig['hc'], 'machine' | 'space' | 'tag'>>;
      workspace?: Partial<Pick<NodeConfig['workspace'], 'path' | 'isolation' | 'inherit_from'>>;
      agent?: Partial<Pick<NonNullable<NodeConfig['agent']>, 'client' | 'role' | 'config'>>;
      permissions?: NodeConfig['permissions'] | null;
      cmd?: string | null;
    },
  ): MissionFile {
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    const parsedBefore = parseMissionYaml(current);
    const existing = parsedBefore.nodes.find((n) => n.id === nodeId);
    if (!existing) {
      throw new Error(`Node "${nodeId}" not found in mission "${missionId}"`);
    }

    if (patch.parent !== undefined) {
      if (patch.parent === nodeId) {
        throw new Error(`Node "${nodeId}" cannot be its own parent`);
      }
      if (patch.parent !== null) {
        if (!parsedBefore.nodes.some((n) => n.id === patch.parent)) {
          throw new Error(`Parent node "${patch.parent}" not found in mission "${missionId}"`);
        }
        // Prevent cycles: walk ancestors of new parent
        const byId = new Map(parsedBefore.nodes.map((n) => [n.id, n]));
        let cursor: string | null = patch.parent;
        const visited = new Set<string>();
        while (cursor) {
          if (cursor === nodeId) {
            throw new Error(`Setting parent "${patch.parent}" on "${nodeId}" creates a cycle`);
          }
          if (visited.has(cursor)) break;
          visited.add(cursor);
          cursor = byId.get(cursor)?.parent ?? null;
        }
      }
    }

    const clientChanged = Boolean(
      existing.agent &&
        patch.agent?.client !== undefined &&
        patch.agent.client !== existing.agent.client,
    );

    const mergeAgentConfig = () => {
      if (!existing.agent) return undefined;
      if (patch.agent?.config === undefined) {
        // When switching Harness without providing a new config, clear stale model override from old Harness
        if (clientChanged && existing.agent.config) {
          const { model: _oldModel, ...rest } = existing.agent.config;
          return Object.keys(rest).length > 0 ? rest : undefined;
        }
        return existing.agent.config;
      }
      const base: Record<string, unknown> = { ...(existing.agent.config ?? {}) };
      for (const [k, v] of Object.entries(patch.agent.config as Record<string, unknown>)) {
        if (v === undefined || v === null || v === '') {
          delete base[k];
        } else {
          base[k] = v;
        }
      }
      return Object.keys(base).length > 0 ? base : undefined;
    };

    const mergedConfig = mergeAgentConfig();

    const merged: NodeConfig = {
      ...existing,
      description: patch.description !== undefined ? patch.description : existing.description,
      parent: patch.parent !== undefined ? patch.parent : existing.parent,
      hc: {
        ...existing.hc,
        ...(patch.hc?.machine !== undefined ? { machine: patch.hc.machine } : {}),
        ...(patch.hc?.space !== undefined ? { space: patch.hc.space } : {}),
        ...(patch.hc?.tag !== undefined ? { tag: patch.hc.tag } : {}),
      },
      workspace: {
        ...existing.workspace,
        ...(patch.workspace?.path !== undefined ? { path: patch.workspace.path } : {}),
        ...(patch.workspace?.isolation !== undefined
          ? { isolation: patch.workspace.isolation }
          : {}),
        ...(patch.workspace?.inherit_from !== undefined
          ? { inherit_from: patch.workspace.inherit_from }
          : {}),
      },
      agent:
        existing.agent && patch.agent
          ? {
              ...existing.agent,
              ...(patch.agent.client !== undefined ? { client: patch.agent.client } : {}),
              ...(patch.agent.role !== undefined ? { role: patch.agent.role } : {}),
              ...(clientChanged ? { session_id: null } : {}),
              ...(mergedConfig ? { config: mergedConfig } : {}),
            }
          : existing.agent,
    };
    if (
      patch.workspace?.path !== undefined &&
      patch.workspace.path !== existing.workspace.path &&
      patch.workspace.inherit_from === undefined
    ) {
      delete merged.workspace.inherit_from;
    }
    if (merged.agent && !mergedConfig) {
      delete merged.agent.config;
    }
    if (patch.name !== undefined) {
      const trimmedName = patch.name?.trim() ?? '';
      if (trimmedName) {
        merged.name = trimmedName;
      } else {
        delete merged.name;
      }
    }
    if (patch.cmd !== undefined) {
      const trimmedCmd = patch.cmd?.trim() ?? '';
      if (trimmedCmd) {
        merged.cmd = trimmedCmd;
      } else {
        delete merged.cmd;
      }
    }
    if (patch.permissions !== undefined) {
      if (patch.permissions === null || patch.permissions.spawn_machines === 'self') {
        delete merged.permissions;
      } else {
        merged.permissions = patch.permissions;
      }
    }

    const doc = parseDocument(current);
    const nodes = doc.get('nodes') as
      | {
          items?: Array<{
            get: (k: string) => unknown;
            set: (k: string, v: unknown) => void;
            delete?: (k: string) => boolean;
          }>;
        }
      | undefined;
    const item = nodes?.items?.find((it) => it.get('id') === nodeId);
    if (!item) {
      throw new Error(`Node "${nodeId}" not found in mission "${missionId}"`);
    }

    if (patch.name !== undefined) {
      if (merged.name) {
        item.set('name', merged.name);
      } else {
        item.delete?.('name');
      }
    }
    item.set('description', merged.description);
    item.set('parent', merged.parent);
    item.set('hc', doc.createNode(merged.hc));
    item.set('workspace', doc.createNode(merged.workspace));
    if (merged.agent) {
      item.set('agent', doc.createNode(merged.agent));
    }
    if (patch.name !== undefined) {
      const trimmedName = patch.name?.trim() ?? '';
      if (trimmedName) {
        merged.name = trimmedName;
      } else {
        delete merged.name;
      }
    }
    if (patch.cmd !== undefined) {
      if (merged.cmd) {
        item.set('cmd', merged.cmd);
      } else {
        item.delete?.('cmd');
      }
    }
    if (patch.permissions !== undefined) {
      if (merged.permissions) {
        item.set('permissions', doc.createNode(merged.permissions));
      } else {
        item.delete?.('permissions');
      }
    }

    const binding = parsedBefore.mission.overleaf;
    if (binding?.nodeId === nodeId && binding.state !== 'paused' && (
      merged.workspace.path !== binding.directory || merged.hc.machine !== binding.machine ||
      merged.workspace.isolation !== 'none' || merged.workspace.inherit_from
    )) {
      doc.setIn(['mission', 'overleaf'], doc.createNode(
        pauseOverleaf(binding, 'Maintainer workspace changed. Verify the binding again.'),
      ));
    }

    const updatedYaml = doc.toString();
    const parsedAfter = parseMissionYaml(updatedYaml);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));
    this.syncNodesToDb(missionId, parsedAfter.nodes);
    return parsedAfter;
  }

  removeNodeFromMission(missionId: string, nodeId: string): MissionFile {
    return this.removeNodeAndPromoteChildren(missionId, nodeId).mission;
  }

  /** Apply the removal and every direct parent change in a single, comment-preserving write. */
  removeNodeAndPromoteChildren(missionId: string, nodeId: string) {
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    const { nodes, mission: { overleaf } } = parseMissionYaml(current);
    const index = nodes.findIndex((node) => node.id === nodeId);
    const removed = nodes[index];
    if (!removed) {
      throw new Error(`Node "${nodeId}" not found in mission "${missionId}"`);
    }

    const doc = parseDocument(current);
    const promoted = new Set<string>();
    nodes.forEach((node, i) => {
      if (node.parent !== nodeId) return;
      doc.setIn(['nodes', i, 'parent'], removed.parent);
      promoted.add(node.id);
    });
    doc.deleteIn(['nodes', index]);
    if (overleaf?.nodeId === nodeId) {
      doc.setIn(['mission', 'overleaf'], doc.createNode(
        pauseOverleaf(overleaf, 'Maintainer removed. Verify the binding to recreate it.'),
      ));
    }
    const updatedYaml = doc.toString();
    const mission = parseMissionYaml(updatedYaml);
    this.db.transaction(() => {
      this.syncNodesToDb(missionId, mission.nodes);
      // Retire delegate subscriptions so watchdog events follow the new parent
      // and cannot reach an unrelated node that later reuses the old ID.
      this.db
        .update(schema.subscriptions)
        .set({ active: false })
        .where(and(
          eq(schema.subscriptions.missionId, missionId),
          or(eq(schema.subscriptions.parentNode, nodeId), eq(schema.subscriptions.childNode, nodeId)),
        ))
        .run();
      this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));
    });
    return { mission, children: mission.nodes.filter((node) => promoted.has(node.id)) };
  }

  /**
   * Reorders declared nodes inside `mission.yaml` (preserving per-node comments and
   * keeping any omitted existing IDs in their relative order so no node is ever dropped).
   */
  reorderNodesInMission(missionId: string, orderedIds: string[]): MissionFile {
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    const doc = parseDocument(current);
    const nodes = doc.get('nodes') as
      | { items?: Array<{ get: (k: string) => unknown }> }
      | undefined;
    if (!nodes?.items || nodes.items.length === 0) {
      return parseMissionYaml(current);
    }

    const byId = new Map<string, { get: (k: string) => unknown }>();
    const existingOrder: string[] = [];
    for (const item of nodes.items) {
      const idVal = item.get('id');
      if (typeof idVal === 'string' && !byId.has(idVal)) {
        byId.set(idVal, item);
        existingOrder.push(idVal);
      }
    }

    const nextItems: Array<{ get: (k: string) => unknown }> = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const hit = byId.get(id);
      if (hit && !seen.has(id)) {
        seen.add(id);
        nextItems.push(hit);
      }
    }
    for (const id of existingOrder) {
      if (!seen.has(id)) {
        const hit = byId.get(id);
        if (hit) nextItems.push(hit);
      }
    }

    nodes.items = nextItems;
    const updatedYaml = doc.toString();
    const parsedAfter = parseMissionYaml(updatedYaml);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));
    return parsedAfter;
  }

  /**
   * Updates Mission metadata, scheduler, and recovery blocks in `mission.yaml` (preserving comments)
   * and syncs SQLite `missions` row (ADR-0007 D8).
   */
  updateMissionMeta(
    missionId: string,
    patch: {
      name?: string;
      template?: MissionTemplate;
      overleaf?: OverleafBinding | null;
      status?: string;
      background?: string;
      knowledge?: KnowledgeRef[];
      scheduler?: Partial<MissionSchedulerConfig>;
      recovery?: Partial<MissionRecoveryConfig>;
    },
    actorNode = 'operator:ui',
  ): MissionFile {
    const existingRow = this.getMissionRow(missionId);
    if (!existingRow) {
      throw new Error(`Mission "${missionId}" not found`);
    }
    if (existingRow.archivedAt != null) {
      throw new Error(`Restore archived Mission "${missionId}" before editing`);
    }
    if (patch.status !== undefined && patch.status !== 'active' && patch.status !== 'paused') {
      throw new Error(`Invalid mission status "${patch.status}"; expected "active" or "paused"`);
    }
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    let overleaf = patch.overleaf;
    if ((patch.status ?? existingRow.status) !== 'active' && overleaf !== null) {
      const binding = overleaf ?? parseMissionYaml(current).mission.overleaf;
      if (binding && binding.state !== 'paused') {
        overleaf = pauseOverleaf(binding, 'Mission paused. Verify the binding after resuming.');
      }
    }
    const updatedYaml = patchMissionMetaInYaml(current, {
      name: patch.name,
      template: patch.template,
      overleaf,
      background: patch.background,
      knowledge: patch.knowledge,
      scheduler: patch.scheduler,
      recovery: patch.recovery,
    });
    const parsedAfter = parseMissionYaml(updatedYaml);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));

    const now = Date.now();
    this.db
      .update(schema.missions)
      .set({
        name: parsedAfter.mission.name,
        template: parsedAfter.mission.template,
        status: patch.status ?? existingRow.status,
        updatedAt: now,
      })
      .where(eq(schema.missions.id, missionId))
      .run();

    this.appendEvent({
      missionId,
      actorNode,
      kind: 'mission.updated',
      payload: {
        name: parsedAfter.mission.name,
        template: parsedAfter.mission.template,
        status: patch.status ?? existingRow.status,
        templateUpdated: patch.template !== undefined,
        schedulerUpdated: patch.scheduler !== undefined,
        recoveryUpdated: patch.recovery !== undefined,
        backgroundUpdated: patch.background !== undefined,
        knowledgeUpdated: patch.knowledge !== undefined,
      },
    });

    return parsedAfter;
  }

  /**
   * Safely removes a Mission from SQLite (cascade) and either moves `.muho/missions/<id>/`
   * into `$MUHO_HOME/.trash/<id>-<ts>/` (default) or physically purges it when `purgeFiles: true`.
   * NEVER touches user business workspaces or source repos (ADR-0007 D8).
   */
  deleteMission(
    missionId: string,
    options?: { purgeFiles?: boolean },
  ): { deleted: boolean; trashPath: string | null } {
    const existingRow = this.getMissionRow(missionId);
    if (!existingRow) {
      return { deleted: false, trashPath: null };
    }

    this.db.delete(schema.missions).where(eq(schema.missions.id, missionId)).run();

    const rootDir = this.missionRoot(missionId);
    let trashPath: string | null = null;
    if (existsSync(rootDir)) {
      if (options?.purgeFiles) {
        rmSync(rootDir, { recursive: true, force: true });
      } else {
        const trashDir = join(this.muhoHome, '.trash');
        mkdirSync(trashDir, { recursive: true });
        trashPath = join(trashDir, `${missionId}-${Date.now()}`);
        renameSync(rootDir, trashPath);
      }
    }
    return { deleted: true, trashPath };
  }

  readAgentsMd(missionId: string): string {
    const p = this.missionAgentsMdPath(missionId);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }

  writeAgentsMd(missionId: string, content: string): string {
    const p = this.missionAgentsMdPath(missionId);
    const hash = writeAtomicFile(p, content);
    this.recordWrittenHash(p, hash);
    return hash;
  }

  /**
   * Append-only audit event: writes to SQLite `events` table AND appends a redacted
   * JSONL line to `missions/<id>/events.jsonl`.
   */
  appendEvent(input: AppendEventInput): {
    id: string;
    missionId: string;
    ts: number;
    actorNode: string;
    targetNode: string | null;
    kind: string;
    payloadJson: string;
  } {
    const id = `EV-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const ts = Date.now();
    const redactedPayloadJson = redactSecrets(JSON.stringify(input.payload));
    const row = {
      id,
      missionId: input.missionId,
      ts,
      actorNode: input.actorNode,
      targetNode: input.targetNode ?? null,
      kind: input.kind,
      payloadJson: redactedPayloadJson,
    };

    this.db.insert(schema.events).values(row).run();

    const delta = classifyActivityEvent(input.kind);
    if (delta) {
      this.recordActivityDelta({
        missionId: input.missionId,
        ts,
        busyMs: 0,
        ...delta,
      });
    }

    const jsonlPath = this.missionEventsJsonlPath(input.missionId);
    mkdirSync(dirname(jsonlPath), { recursive: true });
    appendFileSync(jsonlPath, `${JSON.stringify(row)}\n`, 'utf8');

    return row;
  }

  listEvents(missionId: string, limit = 100) {
    return this.db
      .select()
      .from(schema.events)
      .where(eq(schema.events.missionId, missionId))
      .orderBy(desc(schema.events.ts))
      .limit(limit)
      .all();
  }

  /** Recover the former maintainer after an unlink, even if its display name changed. */
  lastOverleafMaintainer(missionId: string) {
    const { events } = schema;
    return this.db.select({ nodeId: events.targetNode }).from(events)
      .where(and(eq(events.missionId, missionId), eq(events.kind, 'overleaf.ready')))
      .orderBy(desc(events.ts)).limit(1).get()?.nodeId;
  }

  // ---- Hourly Activity Rollup Ledger (Last 24 Hours) ----

  recordActivityDelta(input: {
    missionId: string;
    ts?: number;
    busyMs?: number;
    runs?: number;
    retries?: number;
    errors?: number;
    events?: number;
  }): void {
    const busyMs = Math.max(0, Math.round(input.busyMs ?? 0));
    const runs = Math.max(0, Math.round(input.runs ?? 0));
    const retries = Math.max(0, Math.round(input.retries ?? 0));
    const errors = Math.max(0, Math.round(input.errors ?? 0));
    const events = Math.max(0, Math.round(input.events ?? 0));
    if (busyMs === 0 && runs === 0 && retries === 0 && errors === 0 && events === 0) return;

    const bucketTs = hourBucketStart(input.ts ?? Date.now());
    this.db
      .insert(schema.activityHourly)
      .values({
        bucketTs,
        missionId: input.missionId,
        busyMs,
        runs,
        retries,
        errors,
        events,
      })
      .onConflictDoUpdate({
        target: [schema.activityHourly.bucketTs, schema.activityHourly.missionId],
        set: {
          busyMs: sql`${schema.activityHourly.busyMs} + ${busyMs}`,
          runs: sql`${schema.activityHourly.runs} + ${runs}`,
          retries: sql`${schema.activityHourly.retries} + ${retries}`,
          errors: sql`${schema.activityHourly.errors} + ${errors}`,
          events: sql`${schema.activityHourly.events} + ${events}`,
        },
      })
      .run();
  }

  /**
   * Splits a continuous working span `[startTs, endTs]` across UTC hour buckets so
   * long-running turns accurately illuminate every hour they spanned.
   */
  recordActivitySpan(missionId: string, startTs: number, endTs: number): void {
    if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || endTs <= startTs) return;
    let cursor = Math.floor(startTs);
    const limit = Math.floor(endTs);
    while (cursor < limit) {
      const nextHour = hourBucketStart(cursor) + ACTIVITY_HOUR_MS;
      const chunkEnd = Math.min(limit, nextHour);
      const chunkMs = chunkEnd - cursor;
      if (chunkMs > 0) {
        this.recordActivityDelta({ missionId, ts: cursor, busyMs: chunkMs });
      }
      cursor = chunkEnd;
    }
  }

  /**
   * One-time idempotent backfill for upgrading installations so the last 24h widget
   * shows existing event history immediately instead of starting blank.
   */
  backfillActivityFromEventsIfEmpty(nowTs = Date.now()): number {
    const existing = this.db
      .select({ bucketTs: schema.activityHourly.bucketTs })
      .from(schema.activityHourly)
      .limit(1)
      .get();
    if (existing) return 0;

    const cutoff = hourBucketStart(nowTs) - 23 * ACTIVITY_HOUR_MS;
    const rows = this.db
      .select({
        missionId: schema.events.missionId,
        ts: schema.events.ts,
        kind: schema.events.kind,
      })
      .from(schema.events)
      .where(gte(schema.events.ts, cutoff))
      .all();

    let seeded = 0;
    for (const row of rows) {
      const delta = classifyActivityEvent(row.kind);
      if (!delta) continue;
      this.recordActivityDelta({
        missionId: row.missionId,
        ts: row.ts,
        ...delta,
      });
      seeded += 1;
    }

    const saRows = this.db
      .select({
        role: schema.superagentEntries.role,
        focusMissionId: schema.superagentEntries.focusMissionId,
        createdAt: schema.superagentEntries.createdAt,
      })
      .from(schema.superagentEntries)
      .where(gte(schema.superagentEntries.createdAt, cutoff))
      .all();

    for (const row of saRows) {
      if (row.role !== 'user' && row.role !== 'assistant') continue;
      this.recordActivityDelta({
        missionId: row.focusMissionId?.trim() || GLOBAL_ACTIVITY_MISSION_ID,
        ts: row.createdAt,
        events: 1,
        runs: row.role === 'assistant' ? 1 : 0,
      });
      seeded += 1;
    }
    return seeded;
  }

  private scanSessionMirrorActivity(
    windowStartTs: number,
    windowEndTs: number,
    missionFilter: string | null,
  ): Map<string, { busyMs: number; turns: number; steps: number }> {
    pruneSessionActivityCache(windowStartTs);
    const out = new Map<string, { busyMs: number; turns: number; steps: number }>();
    const missionsDir = join(this.muhoHome, 'missions');
    if (!existsSync(missionsDir)) return out;

    let missionNames: string[] = [];
    if (missionFilter) {
      missionNames = [missionFilter];
    } else {
      try {
        missionNames = readdirSync(missionsDir);
      } catch {
        return out;
      }
    }

    for (const mId of missionNames) {
      const sessionsDir = join(missionsDir, mId, 'sessions');
      if (!existsSync(sessionsDir)) continue;
      let files: string[];
      try {
        files = readdirSync(sessionsDir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith('.jsonl')) continue;
        const fullPath = join(sessionsDir, file);
        let st: ReturnType<typeof statSync>;
        try {
          st = statSync(fullPath);
        } catch {
          continue;
        }
        if (!st.isFile() || st.mtimeMs < windowStartTs) continue;
        const parsed = parseSessionFileActivity(fullPath, st.mtimeMs, st.size);
        for (const [bTs, cell] of parsed.byBucket) {
          if (bTs < windowStartTs || bTs >= windowEndTs) continue;
          const key = `${bTs}\0${mId}`;
          let agg = out.get(key);
          if (!agg) {
            agg = { busyMs: 0, turns: 0, steps: 0 };
            out.set(key, agg);
          }
          agg.busyMs += cell.busyMs;
          agg.turns += cell.turns;
          agg.steps += cell.steps;
        }
      }
    }
    return out;
  }

  getActivity24h(options?: {
    missionId?: string | null;
    nowTs?: number;
    liveSpans?: Array<{ missionId: string; sinceTs: number }>;
  }): Activity24hSummary {
    const nowTs = options?.nowTs ?? Date.now();
    const missionId = options?.missionId?.trim() || null;
    const currentBucket = hourBucketStart(nowTs);
    const windowStartTs = currentBucket - 23 * ACTIVITY_HOUR_MS;
    const windowEndTs = currentBucket + ACTIVITY_HOUR_MS;

    const rows = this.db
      .select({
        bucketTs: schema.activityHourly.bucketTs,
        missionId: schema.activityHourly.missionId,
        busyMs: schema.activityHourly.busyMs,
        runs: schema.activityHourly.runs,
        retries: schema.activityHourly.retries,
        errors: schema.activityHourly.errors,
        events: schema.activityHourly.events,
      })
      .from(schema.activityHourly)
      .where(
        missionId
          ? and(
              gte(schema.activityHourly.bucketTs, windowStartTs),
              lt(schema.activityHourly.bucketTs, windowEndTs),
              eq(schema.activityHourly.missionId, missionId),
            )
          : and(
              gte(schema.activityHourly.bucketTs, windowStartTs),
              lt(schema.activityHourly.bucketTs, windowEndTs),
            ),
      )
      .all();

    // Per `(bucketTs, missionId)` rollup so DB live busyMs and session-mirror busyMs
    // combine via `max` without double counting the same active session.
    const perCell = new Map<
      string,
      { bucketTs: number; busyMs: number; runs: number; retries: number; errors: number; events: number }
    >();
    const ensureCell = (bTs: number, mId: string) => {
      const key = `${bTs}\0${mId}`;
      let cell = perCell.get(key);
      if (!cell) {
        cell = { bucketTs: bTs, busyMs: 0, runs: 0, retries: 0, errors: 0, events: 0 };
        perCell.set(key, cell);
      }
      return cell;
    };

    for (const r of rows) {
      const cell = ensureCell(Number(r.bucketTs), r.missionId);
      cell.busyMs += Number(r.busyMs ?? 0);
      cell.runs += Number(r.runs ?? 0);
      cell.retries += Number(r.retries ?? 0);
      cell.errors += Number(r.errors ?? 0);
      cell.events += Number(r.events ?? 0);
    }

    // Overlay any in-flight working spans not yet flushed to SQLite
    if (options?.liveSpans && options.liveSpans.length > 0) {
      for (const span of options.liveSpans) {
        if (missionId && span.missionId !== missionId) continue;
        const start = Math.max(windowStartTs, Math.floor(span.sinceTs));
        const end = Math.min(nowTs, windowEndTs);
        if (end <= start) continue;
        let cursor = start;
        while (cursor < end) {
          const bTs = hourBucketStart(cursor);
          const nextHour = bTs + ACTIVITY_HOUR_MS;
          const chunkEnd = Math.min(end, nextHour);
          const cell = ensureCell(bTs, span.missionId);
          cell.busyMs += chunkEnd - cursor;
          cursor = chunkEnd;
        }
      }
    }

    // Enrich with accurate per-hour activity reconstructed from local mirrored session JSONLs
    const mirrorMap = this.scanSessionMirrorActivity(windowStartTs, windowEndTs, missionId);
    for (const [key, m] of mirrorMap) {
      const sep = key.indexOf('\0');
      const bTs = Number(key.slice(0, sep));
      const mId = key.slice(sep + 1);
      const cell = ensureCell(bTs, mId);
      cell.busyMs = Math.max(cell.busyMs, m.busyMs);
      cell.runs += m.turns;
      cell.events += m.steps;
    }

    const byBucket = new Map<
      number,
      { busyMs: number; runs: number; retries: number; errors: number; events: number }
    >();
    for (let i = 0; i < 24; i += 1) {
      byBucket.set(windowStartTs + i * ACTIVITY_HOUR_MS, {
        busyMs: 0,
        runs: 0,
        retries: 0,
        errors: 0,
        events: 0,
      });
    }
    for (const cell of perCell.values()) {
      const target = byBucket.get(cell.bucketTs);
      if (!target) continue;
      target.busyMs += cell.busyMs;
      target.runs += cell.runs;
      target.retries += cell.retries;
      target.errors += cell.errors;
      target.events += cell.events;
    }

    const buckets: Activity24hBucket[] = [];
    let totalBusyMs = 0;
    let totalRuns = 0;
    let totalRetries = 0;
    let totalErrors = 0;
    let totalEvents = 0;
    let activeHours = 0;

    for (let i = 0; i < 24; i += 1) {
      const bucketTs = windowStartTs + i * ACTIVITY_HOUR_MS;
      const raw = byBucket.get(bucketTs)!;
      const score = computeActivityScore(raw);
      buckets.push({ bucketTs, ...raw, score });
      totalBusyMs += raw.busyMs;
      totalRuns += raw.runs;
      totalRetries += raw.retries;
      totalErrors += raw.errors;
      totalEvents += raw.events;
      if (score > 0) activeHours += 1;
    }

    return {
      windowStartTs,
      windowEndTs,
      generatedAt: nowTs,
      missionId,
      totals: {
        busyMs: totalBusyMs,
        runs: totalRuns,
        retries: totalRetries,
        errors: totalErrors,
        events: totalEvents,
        activeHours,
      },
      buckets,
    };
  }

  // ---- Global Operator Sessions (above all Missions) ----

  listOperatorSessions() {
    return this.db
      .select()
      .from(schema.operatorSessions)
      .orderBy(schema.operatorSessions.createdAt)
      .all();
  }

  getOperatorSession(id: string) {
    return (
      this.db
        .select()
        .from(schema.operatorSessions)
        .where(eq(schema.operatorSessions.id, id))
        .get() ?? null
    );
  }

  insertOperatorSession(row: typeof schema.operatorSessions.$inferInsert) {
    this.db.insert(schema.operatorSessions).values(row).run();
    return this.getOperatorSession(row.id)!;
  }

  updateOperatorSession(
    id: string,
    patch: Partial<Omit<typeof schema.operatorSessions.$inferInsert, 'id'>>,
  ) {
    this.db
      .update(schema.operatorSessions)
      .set({ ...patch, updatedAt: Date.now() })
      .where(eq(schema.operatorSessions.id, id))
      .run();
    return this.getOperatorSession(id);
  }

  deleteOperatorSession(id: string): boolean {
    const existing = this.getOperatorSession(id);
    if (!existing) return false;
    this.db.delete(schema.operatorSessions).where(eq(schema.operatorSessions.id, id)).run();
    return true;
  }
}
