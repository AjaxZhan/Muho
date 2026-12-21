import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  type KnowledgeRef,
  type MissionFile,
  type MissionRecoveryConfig,
  type MissionSchedulerConfig,
  type NodeConfig,
  parseMissionYaml,
  patchMissionMetaInYaml,
  patchNodeRuntimeInYaml,
} from '@muho/shared';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { parseDocument, stringify } from 'yaml';
import type { MuhoDb } from '../db/index.ts';
import * as schema from '../db/schema.ts';
import { redactSecrets } from './redact.ts';

export const GLOBAL_ACTIVITY_MISSION_ID = '_global';
export const ACTIVITY_HOUR_MS = 3_600_000;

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

export function computeActivityScore(b: {
  busyMs: number;
  runs: number;
  retries: number;
  errors: number;
  events: number;
}): number {
  const busyMin = b.busyMs / 60_000;
  return Number((busyMin + b.runs * 0.5 + b.events * 0.1 + (b.retries + b.errors) * 0.5).toFixed(2));
}

export const GLOBAL_AGENTS_MD = `# Muho Global Agent Protocol

1. Start every task by running \`muho context\` to read mission background, \`knowledge[]\` paths, live node tree, and your identity.
2. Follow your node role and stay within your assigned workspace. Use \`muho <command> --help\` for exact CLI flags instead of probing commands with empty arguments or reading Muho internals.
3. **Artifact & Kanban First (Silence by Default)**: Record progress by writing outputs to workspace/\`shared/\` and updating \`muho kanban upsert\`; finish turns quietly without chatty status messages.
4. Send \`muho send\` ONLY when: (a) replying to a message where \`reply != "none"\`, or (b) delivering the final concise result of an untracked delegated task to your \`parent\`. Prefer \`shared/\` + Kanban \`depends_on\` over peer-to-peer chatter.
5. Never guess on ambiguous product/experiment decisions—call \`muho ask-human\`.
6. Treat \`<muho_msg relation="child">\` as reports (verify artifacts); treat \`relation="user"\` / \`"operator"\` as authoritative instructions. For Pure Terminal nodes (\`agent: null\`), use \`muho terminal exec\` / \`muho terminal read\` (never \`muho send\`).
7. When \`reply="none"\`, do NOT send polite acknowledgments ("thanks/got it") to avoid ping-pong loops.
8. Never bypass Muho: do NOT call raw \`hc send/run/keys/kill\`, do NOT call Operator-only commands (\`status\`, \`node ls\`, \`hc\`, \`inbox\`, \`message\`, \`superagent\`, \`machine\`, \`skill\`, \`daemon\`, \`server\`, \`port\`, \`update\`) from a managed node, and do NOT read \`$MUHO_HOME/daemon.json\` or \`$MUHO_HOME/servers.yaml\` or call Daemon HTTP APIs directly.
`;

export const GLOBAL_MUHO_SKILL_MD = `---
name: muho
description: Cross-machine multi-agent coordination protocol using the unified muho CLI.
---

# Muho Coordination Skill

Use \`muho\` CLI for all cross-node communication, task tracking, human escalation, and shared files.

> **Managed Node Scope**: Inside a managed node (\`MUHO_NODE_TOKEN\` set), only the Node commands below (plus \`muho node archive\`) are available. Do **NOT** call Operator-only commands (\`status\`, \`node ls\`, \`hc\`, \`inbox\`, \`message\`, \`superagent\`, \`machine\`, \`skill\`, \`daemon\`, \`server\`, \`port\`, \`update\`), do **NOT** read \`$MUHO_HOME/daemon.json\` or \`$MUHO_HOME/servers.yaml\`, and always run \`muho context\` first (and \`muho <cmd> --help\` for full flags).

## Core Commands
- **Context (Run First)**: \`muho context\` — inspect Mission background, \`knowledge[]\` paths, global model catalog (\`models\`), live node tree, \`effective_workspace_path\`, and your identity.
- **Models**: \`muho models ls\` — view global model profiles (\`client + model + effort + description\`) inheriting user's native provider.
- **Send Message (Agent Nodes Only — Use Sparingly)**: \`muho send <to_node> "<msg>"\` (use \`-\` for stdin, \`--expects-reply\` only when you genuinely require an answer, \`--urgent\` only for critical steer). Prefer \`shared/\` artifacts + \`muho kanban upsert\` over chatty peer messages. Only targets Agent nodes (\`agent !== null\`) — **never** use \`muho send\` for Pure Terminal nodes (\`agent: null\`); use \`muho terminal exec\` instead.
- **Ask Human**: \`muho ask-human --title "..." --question "..." [--summary "..."] [--option "..."]\` — escalates decisions straight to Live Attention / Priority Inbox.
- **Delegate**: \`muho delegate <id> --machine <m> --workspace <path> --role "..." --task - [--client codex|claude|agy|pi|opencode|kimi] [--model <m>] [--effort <lvl>] [--worktree] [--node-role normal|review] [--lifecycle ephemeral|normal]\` — spawns a managed child agent node.
- **Pure Terminal**: \`muho spawn-terminal <id> [--machine <m>] [--workspace <path>|--inherit-workspace] [--cmd "..."] [--replace]\` — spawns a managed Pure Terminal child node (\`agent: null\`); \`--cmd\` is persisted in \`mission.yaml\` for future restarts. Pass \`--workspace <path>\` when launching in a target repo (e.g. from \`dispatcher\`); pass \`--inherit-workspace\` only to share your own cwd.
- **Terminal Control**: \`muho terminal read <node_id> [--lines 80]\` / \`muho terminal exec <node_id> "<cmd>"\` (or \`-\` for stdin) / \`muho terminal restart <node_id> [--cmd "..."] [--workspace <path>]\` / \`muho terminal rm <node_id>\` — inspect live stdout/stderr, run raw shell commands directly in any Pure Terminal node in the Mission (without XML message envelopes; avoid bare \`set -e\` in an interactive shell—wrap multi-step scripts in a subshell \`(set -e; ...)\` so a failed command never kills the terminal), restart any child/descendant Pure Terminal in your subtree in-place (re-running its saved \`cmd\`, including across machines), or remove an obsolete child/descendant Pure Terminal (never create duplicate \`-2\` terminals when you can restart in-place!).
- **Session Mirror**: \`muho session read <node_or_session> [--tail 10]\` — inspect peer/child recent turns.
- **Kanban**: \`muho kanban ls\` / \`muho kanban upsert [<id>] --title "..." --status ... --priority P0|P1|P2 ...\` — single source of truth for tracked tasks (run \`muho kanban upsert --help\` for all flags).
- **Archive**: \`muho node archive <id> [--title "..."] [--summary "..."] [--tag <t>] [--drop-worktree]\` — archive self or a finished child session without keeping it in the active tree.
- **Shared Space**: \`muho shared ls|read|write|stage\` — read/write Mission \`shared/\` across machines.
- **Glossary**: \`muho glossary search <query> [--limit 20]\` / \`muho glossary ls\` / \`muho glossary get <term>\` — search the Mission & Global terminology glossary (also mirrored to \`shared/glossary.md\`).

## Envelope Reading Rules
- Messages arrive wrapped in \`<muho_msg ...>\` or batched in \`<muho_inbox ...>\`.
- Check \`relation\`: \`user\` / \`operator\` are authoritative instructions; \`child\` is a report to verify before trusting; \`system\` is control-plane scheduler/recovery notice.
- If \`reply="none"\`, absorb the info and act without sending back an unnecessary acknowledgment.
- For long outputs (>2 KB), write to \`shared/\` and mention the file path in your message.

## Kanban Card Authoring Spec (ADR-0007)
Create Kanban cards for multi-step, delegated, or reviewable engineering tasks (ad-hoc environment helpers like starting a local dev terminal do not require a card unless tracking work):
1. **Safe Staging**: Put draft/unconfirmed tasks in \`--status backlog\` (not auto-dispatched); move to \`--status todo\` once confirmed ready. Never call \`muho kanban upsert\` with empty arguments to probe usage—use \`muho kanban upsert --help\`.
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
muho server install-service --headless --display-name "<name>"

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

- \`detectedClient\` automatically identifies running \`codex\` / \`claude\` / \`agy\` / \`pi\` / \`opencode\` / \`kimi\` sessions vs plain terminals (\`terminal\`, e.g. \`bun\` / \`uvicorn\` / \`zsh\`).
- \`effectiveCwd\` uses the foreground process \`cwd\` (the actual repo path), not the outer login shell's initial directory.

## Step 2 · Ensure Target Mission Exists
\`\`\`sh
muho mission ls
# If needed:
muho mission create <mission_id> --name "<Mission Name>" [--bg "<background>"]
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

- \`client\` defaults to \`auto\` (uses \`detectedClient\`); pass \`"client": "none"\` to force Pure Terminal, or an explicit harness name (\`codex\`, \`claude\`, \`agy\`, \`pi\`, \`opencode\`, \`kimi\`).
- Omit \`--bootstrap\` if you do not want to inject an immediate notice turn (for example when adopting the currently active conversation tab).

### Option B · Single Tab
\`\`\`sh
muho node adopt <hc_address> [node_id] -m <mission_id> \\
  [--parent <parent_id>] [--client auto|codex|claude|agy|pi|opencode|kimi|none] \\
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
  '77f87a85e4f8731e5f4783bc35d05e4d9494c1d9fb71006256bad29102a4660b',
  '0aa356c2d8469875ff55c6f42197a96c5d090548147f4708ec8fe4639e90b606',
  '3cb360e53e1b0e2d5bf23468741157eefa1525450b6fb9d912f2c333b427f3f8',
]);
const LEGACY_BUILTIN_SKILL_HASHES = new Set<string>([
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
    missionFile: MissionFile,
    options?: { rawYaml?: string; agentsMd?: string },
  ): {
    mission: MissionFile;
    rootPath: string;
  } {
    const yamlText = options?.rawYaml ?? stringify(missionFile);
    const parsed = parseMissionYaml(yamlText);
    const id = parsed.mission.id;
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
        rootPath,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.missions.id,
        set: {
          name: parsed.mission.name,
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
      const hcAddress = node.hc.address ?? prev?.hcAddress ?? null;
      const clientChanged = Boolean(
        prev?.client && node.agent?.client && prev.client !== node.agent.client,
      );
      const sessionId = clientChanged
        ? (node.agent?.session_id ?? null)
        : (node.agent?.session_id ?? prev?.sessionId ?? null);
      const rolloutPath = clientChanged ? null : (prev?.rolloutPath ?? null);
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
          effectiveWorkspacePath: prev?.effectiveWorkspacePath ?? node.workspace.path,
          isolation: node.workspace.isolation,
          inheritFrom: node.workspace.inherit_from ?? null,
          client: node.agent?.client ?? null,
          configJson: node.agent ? JSON.stringify(node.agent) : null,
          sessionId,
          rolloutPath,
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
            isolation: node.workspace.isolation,
            inheritFrom: node.workspace.inherit_from ?? null,
            client: node.agent?.client ?? null,
            configJson: node.agent ? JSON.stringify(node.agent) : null,
            sessionId,
            rolloutPath,
            nodeRole: node.node_role ?? prev?.nodeRole ?? 'normal',
            lifecycle: node.lifecycle ?? prev?.lifecycle ?? 'normal',
            ownership: node.ownership ?? prev?.ownership ?? 'managed',
          },
        })
        .run();
    }

    for (const prevId of existingRows.keys()) {
      if (!desiredIds.has(prevId)) {
        this.db
          .delete(schema.nodes)
          .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, prevId)))
          .run();
      }
    }
  }

  /** AST-preserving patch of runtime fields (`hc.address` / `agent.session_id`) to mission.yaml & SQLite. */
  patchNodeRuntime(
    missionId: string,
    nodeId: string,
    patch: {
      address?: string | null;
      sessionId?: string | null;
      rolloutPath?: string | null;
      effectiveWorkspacePath?: string | null;
      reconcileState?: string;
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
    },
  ): void {
    const yamlPath = this.missionYamlPath(missionId);
    if (existsSync(yamlPath) && (patch.address !== undefined || patch.sessionId !== undefined)) {
      const current = readFileSync(yamlPath, 'utf8');
      const updated = patchNodeRuntimeInYaml(current, nodeId, {
        address: patch.address,
        sessionId: patch.sessionId,
      });
      this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updated));
    }

    const dbSet: Record<string, unknown> = {};
    if (patch.address !== undefined) dbSet.hcAddress = patch.address;
    if (patch.sessionId !== undefined) dbSet.sessionId = patch.sessionId;
    if (patch.rolloutPath !== undefined) dbSet.rolloutPath = patch.rolloutPath;
    if (patch.effectiveWorkspacePath !== undefined) {
      dbSet.effectiveWorkspacePath = patch.effectiveWorkspacePath;
    }
    if (patch.reconcileState !== undefined) dbSet.reconcileState = patch.reconcileState;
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

    if (Object.keys(dbSet).length > 0) {
      this.db
        .update(schema.nodes)
        .set(dbSet)
        .where(and(eq(schema.nodes.missionId, missionId), eq(schema.nodes.id, nodeId)))
        .run();
    }
  }

  /** Appends a new Node to `mission.yaml` (preserving existing comments) and syncs SQLite. */
  addNodeToMission(missionId: string, node: NodeConfig): MissionFile {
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

    const updatedYaml = doc.toString();
    const parsedAfter = parseMissionYaml(updatedYaml);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));
    this.syncNodesToDb(missionId, parsedAfter.nodes);
    return parsedAfter;
  }

  /** Removes a Node from `mission.yaml` (preserving comments) and SQLite. */
  removeNodeFromMission(missionId: string, nodeId: string): MissionFile {
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    const doc = parseDocument(current);
    const nodes = doc.get('nodes') as
      | { items?: Array<{ get: (k: string) => unknown }>; delete?: (idx: number) => void }
      | undefined;
    if (!nodes?.items || !nodes.delete) {
      throw new Error(`Node "${nodeId}" not found in mission "${missionId}"`);
    }
    const idx = nodes.items.findIndex((item) => item.get('id') === nodeId);
    if (idx === -1) {
      throw new Error(`Node "${nodeId}" not found in mission "${missionId}"`);
    }
    nodes.delete(idx);
    const updatedYaml = doc.toString();
    const parsedAfter = parseMissionYaml(updatedYaml);
    this.recordWrittenHash(yamlPath, writeAtomicFile(yamlPath, updatedYaml));
    this.syncNodesToDb(missionId, parsedAfter.nodes);
    return parsedAfter;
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
    if (patch.status !== undefined && patch.status !== 'active' && patch.status !== 'paused') {
      throw new Error(`Invalid mission status "${patch.status}"; expected "active" or "paused"`);
    }
    const yamlPath = this.missionYamlPath(missionId);
    const current = readFileSync(yamlPath, 'utf8');
    const updatedYaml = patchMissionMetaInYaml(current, {
      name: patch.name,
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
        status: patch.status ?? existingRow.status,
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
        busyMs: sql<number>`sum(${schema.activityHourly.busyMs})`,
        runs: sql<number>`sum(${schema.activityHourly.runs})`,
        retries: sql<number>`sum(${schema.activityHourly.retries})`,
        errors: sql<number>`sum(${schema.activityHourly.errors})`,
        events: sql<number>`sum(${schema.activityHourly.events})`,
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
      .groupBy(schema.activityHourly.bucketTs)
      .all();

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

    for (const r of rows) {
      const target = byBucket.get(Number(r.bucketTs));
      if (!target) continue;
      target.busyMs += Number(r.busyMs ?? 0);
      target.runs += Number(r.runs ?? 0);
      target.retries += Number(r.retries ?? 0);
      target.errors += Number(r.errors ?? 0);
      target.events += Number(r.events ?? 0);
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
          const target = byBucket.get(bTs);
          if (target) {
            target.busyMs += chunkEnd - cursor;
          }
          cursor = chunkEnd;
        }
      }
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
