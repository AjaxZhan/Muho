import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  buildSelfRelayArgs,
  buildSelfRelayEnv,
  type DaemonRuntimeInfo,
  detectRuntimeMode,
  getMuhoBuildInfo,
  hasLiveDesktopSupervisor,
  isValidMachineName,
  loadOrCreateServerIdentity,
  MUHO_RESTART_EXIT_CODE,
  MuhoDaemon,
  parsePairingUri,
  validateSshTarget,
  writeAtomicFile,
} from '@muho/core';
import { HcConnectClient } from '@muho/hc-client';
import {
  type ClientTokenInfo,
  HARNESS_CLI_ENUM_TEXT,
  MissionTemplateSchema,
  type ServerIdentity,
  type ServerProfile,
} from '@muho/shared';
import {
  CLI_EXIT_CODES,
  formatCliError,
  type ResolvedCliContext,
  resolveCliContext,
} from './context.ts';
import { startCliPortForward } from './port-forward.ts';
import {
  deleteServerCredential,
  deterministicPortForServer,
  findLiveTunnelForServer,
  loadServerCredentials,
  loadServersConfig,
  loadServersConfigStrict,
  posixSingleQuote,
  privateSshControlPath,
  renderServiceTemplate,
  saveServerCredential,
  saveServersConfig,
  validateSshHost,
} from './servers-store.ts';

export interface CliIo {
  cwd: string;
  env: Record<string, string | undefined>;
  isTty: boolean;
  readStdin: () => Promise<string>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

const VALUE_FLAGS = new Set([
  'm',
  'mission',
  'port',
  'local',
  'host',
  'public-url',
  'name',
  'template',
  'bg',
  'from-file',
  'machine',
  'workspace',
  'parent',
  'space',
  'tag',
  'client',
  'model',
  'effort',
  'role',
  'desc',
  'kind',
  'title',
  'summary',
  'question',
  'option',
  'task',
  'cmd',
  'status',
  'priority',
  'assignee',
  'field',
  'artifact',
  'version',
  'type',
  'values',
  'default',
  'offset',
  'limit',
  'mode',
  'sha256',
  'dest',
  'tail',
  'complexity',
  't-machine',
  't-workspace',
  'depends-on',
  'acceptance-type',
  'acceptance-criteria',
  'lifecycle',
  'node-role',
  'scheduler-enabled',
  'max-concurrent',
  'max-rework',
  'recovery-auto-resume',
  'max-resume-attempts',
  'card',
  'revision',
  'reviewer',
  'request',
  'verdict',
  'evidence',
  'scope',
  'acceptance',
  'to',
  'claim',
  'reason',
  'verification',
  'dispatcher-node',
  'q',
  'node-id',
  'tags',
  'lines',
  'web-dist',
  'subpath',
  'ref',
  'skill',
  'plan',
  'wait-pid',
  'as',
  'S',
  'server',
  'ssh-host',
  'remote-port',
  'url',
  'pair',
  'token',
  'tls-sha256',
  'client-machine-id',
  'machine-id',
  'display-name',
  'focus-mission',
  'focus-node',
  'reply-to',
  'origin-entry-id',
  'delivery',
  'idempotency-key',
  'search',
  'around',
  'recent',
]);

const REPEATABLE_FLAGS = new Set(['option', 'field', 'artifact', 'tag', 'origin-entry-id']);

export function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const key = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
      let val: string | boolean = true;
      if (eq !== -1) {
        val = tok.slice(eq + 1);
      } else if (VALUE_FLAGS.has(key) && i + 1 < argv.length) {
        val = argv[++i];
      }
      if (REPEATABLE_FLAGS.has(key)) {
        const prev = Array.isArray(flags[key]) ? (flags[key] as string[]) : [];
        if (typeof val === 'string') prev.push(val);
        flags[key] = prev;
      } else {
        flags[key] = val;
      }
    } else if (tok.startsWith('-') && tok.length === 2 && tok !== '-') {
      const key = tok.slice(1);
      if (VALUE_FLAGS.has(key) && i + 1 < argv.length) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(tok);
    }
  }

  return { positionals, flags };
}

function strFlag(flags: ParsedArgs['flags'], ...names: string[]): string | undefined {
  for (const n of names) {
    const v = flags[n];
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && v.length > 0) return v[v.length - 1];
  }
  return undefined;
}

function boolFlag(flags: ParsedArgs['flags'], ...names: string[]): boolean {
  return names.some((n) => flags[n] === true);
}

function listFlag(flags: ParsedArgs['flags'], name: string): string[] {
  const v = flags[name];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [v];
  return [];
}

function parseKeyValues(items: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of items) {
    const idx = item.indexOf('=');
    if (idx > 0) {
      out[item.slice(0, idx)] = item.slice(idx + 1);
    }
  }
  return out;
}

function resolveMuhoHome(env: Record<string, string | undefined>): string {
  return resolve(env.MUHO_HOME?.trim() || join(homedir(), '.muho'));
}

function loadLocalDaemonInfo(muhoHome: string): { url: string; token: string } | null {
  const p = join(muhoHome, 'daemon.json');
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<DaemonRuntimeInfo>;
    if (parsed.url && parsed.token) {
      return { url: parsed.url, token: parsed.token };
    }
  } catch {
    return null;
  }
  return null;
}

function parseSimpleEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

function mapErrorKindToExitCode(kind?: string, status?: number): number {
  switch (kind) {
    case 'invalid_params':
    case 'invalid_args':
      return CLI_EXIT_CODES.INVALID_ARGS;
    case 'not_found':
      return CLI_EXIT_CODES.NOT_FOUND;
    case 'forbidden':
    case 'unauthorized':
      return CLI_EXIT_CODES.FORBIDDEN;
    case 'version_conflict':
    case 'conflict':
      return CLI_EXIT_CODES.CONFLICT;
    case 'rate_limited':
      return CLI_EXIT_CODES.RATE_LIMITED;
    case 'machine_offline':
      return CLI_EXIT_CODES.HC_OFFLINE;
    case 'daemon_unreachable':
      return CLI_EXIT_CODES.DAEMON_UNREACHABLE;
    default:
      if (status === 401 || status === 403) return CLI_EXIT_CODES.FORBIDDEN;
      if (status === 404) return CLI_EXIT_CODES.NOT_FOUND;
      if (status === 409) return CLI_EXIT_CODES.CONFLICT;
      if (status === 429) return CLI_EXIT_CODES.RATE_LIMITED;
      return CLI_EXIT_CODES.INVALID_ARGS;
  }
}

async function apiRequest(
  ctx: ResolvedCliContext,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  if (ctx.transport.kind === 'none') {
    throw Object.assign(new Error('Muho Daemon is not running or unreachable'), {
      kind: 'daemon_unreachable',
      hint: 'Start daemon with `muho serve` or configure MUHO_HUB_URL / MUHO_HUB_SOCK',
    });
  }

  const headers: Record<string, string> = { ...extraHeaders };
  if (ctx.token) headers.Authorization = `Bearer ${ctx.token}`;
  if (ctx.mode === 'operator' && ctx.isSuperAgent) {
    headers['X-Muho-Actor'] = 'operator:superagent';
    if (ctx.originEntryIds && !path.endsWith('/send')) {
      headers['X-Muho-Origin-Entry-Ids'] = ctx.originEntryIds.join(',');
    }
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let url: string;
  const fetchInit: RequestInit & { unix?: string } = {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };

  if (ctx.transport.kind === 'unix') {
    url = `http://localhost${path}`;
    fetchInit.unix = ctx.transport.socketPath;
  } else if (ctx.transport.kind === 'http') {
    url = `${ctx.transport.url.replace(/\/$/, '')}${path}`;
  } else {
    throw Object.assign(new Error('hc-relay transport requires active hc session'), {
      kind: 'daemon_unreachable',
    });
  }

  let res: Response;
  try {
    res = await fetch(url, fetchInit);
  } catch (err) {
    throw Object.assign(
      new Error(
        `Cannot reach Muho Daemon at ${url}: ${err instanceof Error ? err.message : String(err)}`,
      ),
      { kind: 'daemon_unreachable', hint: 'Run `muho serve` to start the local daemon' },
    );
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errObj = (data.error ?? {}) as { kind?: string; message?: string; hint?: string };
    throw Object.assign(new Error(errObj.message ?? `HTTP ${res.status}`), {
      kind: errObj.kind,
      hint: errObj.hint,
      httpStatus: res.status,
    });
  }
  return { status: res.status, data };
}

function formatStateFooter(state: unknown): string {
  if (!state || typeof state !== 'object') return '';
  const s = state as {
    mission?: string;
    node?: string;
    parent?: string | null;
    open_cards?: number;
  };
  return `\n[muho_state: mission=${s.mission ?? '?'} node=${s.node ?? '?'} parent=${s.parent ?? 'none'} open_cards=${s.open_cards ?? 0}]`;
}

function emitOutput(
  io: CliIo,
  jsonMode: boolean,
  data: Record<string, unknown>,
  humanFormatter?: (d: Record<string, unknown>) => string,
): void {
  if (jsonMode || !humanFormatter) {
    io.stdout(`${JSON.stringify(data)}\n`);
    return;
  }
  const footer = formatStateFooter(data._state);
  io.stdout(`${humanFormatter(data)}${footer}\n`);
}

function emitError(io: CliIo, kind: string, message: string, hint?: string): void {
  io.stderr(`${JSON.stringify(formatCliError(kind, message, hint))}\n`);
}

async function resolveTextOrStdin(value: string | undefined, io: CliIo): Promise<string> {
  if (value === '-') {
    return await io.readStdin();
  }
  return value ?? '';
}

const GROUP_A_COMMANDS = new Set([
  'serve',
  'server',
  'port',
  'daemon',
  'update',
  'mission',
  'machine',
  'skill',
  'node',
  'hc',
  'archive',
  'reconcile',
  'sync',
  'status',
  'inbox',
  'message',
  'superagent',
]);

const promotionHelp = 'Removal or archive moves direct children up one level. Agent children receive a notice requiring no action or reply.';

function formatRootHelp(ctx: { isNodeMode: boolean; missionId?: string; nodeId?: string }): string {
  if (ctx.isNodeMode) {
    const scope =
      ctx.missionId || ctx.nodeId
        ? ` (mission=${ctx.missionId ?? '?'}, node=${ctx.nodeId ?? '?'})`
        : '';
    return `muho v1.0 — Managed Node CLI${scope}

Start here:
  muho context                              Inspect mission background, notes, personal defaults, live nodes, knowledge paths, models, and self identity
  muho context --delivery <message_id>      Read the message addressed to this node

Collaboration & Execution Commands:
  muho models ls                            List global model profiles (client, model, effort, description)
  muho send <to_node> <msg|-> [options]     Send message to an Agent node (--urgent, --expects-reply, --kind)
  muho ask-human --title <t> --question <q> Escalate decision to Priority Inbox ([--summary <s>] [--option <opt>]...). Omit secrets from Feishu-bound questions.
  muho delegate <id> --machine <m> --workspace <p> --role <r> --task <prompt|-> [options]
  muho spawn-terminal <id> [--machine <m>] [--workspace <p>|--inherit-workspace] [--tag <t>] [--cmd <cmd>] [--replace]
  muho terminal read <node_id> [--lines 80] | exec <node_id> <cmd|-> | restart <node_id> [--cmd <cmd>] | rm <node_id>
  muho session read <node_or_session> [--tail 10]
  muho kanban ls | upsert [card_id] ... | return <id> --claim <id> --reason <text> | review <id> ... | dispatch <id> ... | schema show | schema add-field ...
  muho shared ls [subdir] | read <path> | write <path> <content|-> | stage <path> --dest <dir>
  muho glossary search <query> [--mission-only] [--limit <n>] | ls | get <term>
  muho node archive <node_id> [options]     Archive self or child session (--title, --summary, --tag, --drop-worktree)
  ${promotionHelp}

Run \`muho <command> --help\` (e.g. \`muho delegate --help\`, \`muho kanban upsert --help\`) for all flags.
Note: Running in Managed Node mode — Operator commands (status, node ls, hc, inbox, message, superagent, machine, skill, daemon, server, port, update) are unavailable; use \`muho context\` instead.
`;
  }

  return `muho v1.0 — Cross-Machine Multi-Agent Mission Control CLI

Group A (Operator Mode) [global: --server/-S <id>]:
  muho serve [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--web-dist <dir>] [--headless] [--allow-insecure-bind] [--allow-insecure-http]
  muho server ls | add <id> (--ssh-host <h> | --pair <uri> | --url <u> --token <t>) | use <id> | rm <id>
  muho server info | pair [--public-url <url>] | token ls|create|revoke | install-service [--write]
  muho port listening [--machine <m>] | forward <remote_port> [--local <p>] [--machine <m>]
  muho daemon status | restart
  muho update [--check] [--force] [--restart]
  muho version
  muho mission create <id> [--name <name>] [--template general|research] [--bg <text|->]
  muho mission create --from-file <mission.yaml>  (set mission.template in YAML, default general)
  muho mission ls [--archived] | show [-m <id>] | edit [-m <id>] ... | rm <id> [--keep-terminals] [--purge-files]
  muho mission archive <id> | restore <id>  (human Operator only)
  muho models ls | add <id> --client <c> --model <m> [--effort <lvl>] --desc <text> | rm <id>
  muho machine ls [--refresh] | add [target] [--via <cmd>] [--name <n>] [--install] | connect <m> | rename <m> <new> | rm <m> [--force] | info <m>
  muho skill ls [--refresh] | add <git-url|local-path> [--subpath <dir>] [--name <id>] [--no-sync]
  muho skill update [skill_id] [--no-sync] | sync [--machine <m>] [--skill <id>] [--force] | rm <id>
  muho node add <id> --machine <m> --workspace <p> [--parent <p>] [--tag <t>] [--client ...]
  muho node edit <id> [-m <id>] [--parent <p|none>] [--role <r>] [--desc <text>] [--space <s>] [--tag <t>]
  muho node adopt <hc_address> [node_id] | --plan <file|-> | --space <s> [--tag <q>]... [-m <id>] [--bootstrap]
  muho node ls | rm <id> [--kill-terminal] | resume <id> | attach <id> [--observe] | archive <id> ...
  ${promotionHelp}
  muho archive ls [-m <id>|--all] | show <id> | restore <id> ... | rm <id>
  muho hc ls [--machine <m>] [--space <space>] [--tag <query>] [--unmanaged]
  muho hc check-update | update [--version <v>] [--sync-remotes] | restart
  muho reconcile [-m <id>] [--dry-run|--apply] [--respawn-stopped]
  muho sync [-m <id>] [--push-cli]
  muho status [-m <id>]
  muho inbox ls [-m <id>|--all-missions] [--all] | resolve <item_id> <reply|->
  muho message cancel <message_id> [-m <id>]
  muho superagent task list | route|context|verify|progress|cancel <JSON|->
  muho superagent status | send <msg|-> [--focus-mission <id>] [--focus-node <nid>] [--reply-to <entry_id>] [--idempotency-key <key>] | history [--search <q>|--around <eid>|--recent <n>] | rotate [--summary <text|->]
    Use superagent status --json for Server-side Feishu connection and delivery counts.

Group B (Operator & Managed Node):
  muho context [-m <id>]
  muho models ls
  muho glossary search <query> | ls | get <term>   (Operator also supports add | explain)
  muho send <to_node> <message|-> [--urgent] [--expects-reply] [--kind ...]
    Router only: [--idempotency-key <key>]
  Router actions accept --origin-entry-id <entry_id> once per covered input.
  New Router sends require an active user request. Settlement callbacks are for verification.
  muho ask-human --title <t> --question <q> [--summary <s>] [--option <opt>]...
  muho delegate <id> --machine <m> --workspace <p> --role <r> --task <prompt|-> [options]
  muho spawn-terminal <id> [--machine <m>] [--workspace <p>|--inherit-workspace] [--tag <t>] [--cmd <cmd>] [--replace]
  muho kanban ls | upsert [card_id] ... | request <id> ... | authorize <id> ... | withdraw <id> ... | release <id> ... | schema show | schema add-field <name> ...
  muho shared ls [subdir] | read <path> | write <path> <content|-> | stage <path> --dest <dir>
  muho session read <node_or_session> [--tail 10]
  muho terminal read <node_id> [--lines 80] | exec <node_id> <cmd|-> | restart <node_id> [--cmd <cmd>] | rm <node_id>

Run \`muho <command> --help\` (e.g. \`muho delegate --help\`, \`muho kanban upsert --help\`) for detailed flags.
`;
}

function formatSubcommandHelp(
  cmd: string,
  sub: string | undefined,
  isNodeMode: boolean,
): string | null {
  if (cmd === 'context') {
    return `Usage: muho context [-m <mission_id>] [--json]
${isNodeMode ? '       muho context --delivery <message_id> [--json]  Read your referenced delivery.\nOptional personal_memory and mission_notes are reference data. Read full project notes with muho shared read MEMORY.md.\n' : ''}

Returns mission metadata (background, knowledge[] paths, scheduler/recovery config),
live node tree (including effective_workspace_path and hc_status), model catalog, and your node identity.
`;
  }
  if (cmd === 'send') {
    return `Usage: muho send <to_node> <message|-> [-m <id>] [options]

Dispatchers use muho kanban dispatch for approved tasks.
Sends a structured <muho_msg> envelope to an Agent node (agent !== null).
For Pure Terminal nodes (agent: null), use \`muho terminal exec <node_id> "<shell_command>"\` instead.

Options:
  --urgent                               Skip queue and inject immediately (use sparingly for critical steer)
  --expects-reply                        Mark message as expecting a reply (default: false -> reply="none")
  --kind task|report|request|review|steer|notice
                                         Override auto-inferred message kind
${isNodeMode ? '' : '  --origin-entry-id <entry_id>           Router only, repeat for each active user input (no new sends from callbacks)\n  --idempotency-key <key>                Router only, reuse when retrying the same action\n'}
Tip: Pass \`-\` as <message> to read multi-line text from stdin.
`;
  }
  if (cmd === 'ask-human') {
    return `Usage: muho ask-human --title <title> --question <question> [options]

Options:
  --title <text>                         Short decision title (required)
  --question <text>                      Clear question for the human (required)
  --summary <text>                       Supporting context/options summary
  --option <text>                        Quick-pick option (repeatable)
  --kind need_human|blocked_dialog|error|machine_offline|drift

The Server may relay the title, question and options to the originating Feishu chat. Omit secrets and tool traces.
`;
  }
  if (cmd === 'delegate') {
    return `Usage: muho delegate <node_id> --machine <m> --workspace <path> --role <role> --task <prompt|-> [options]

Required:
  <node_id>                              Unique node ID within the mission
  --machine <m>                          Target hc machine (e.g. local or remote host)
  --workspace <path>                     Working directory path on target machine
  --role <text>                          Concise role description for the child agent

Options:
  --card <id> --revision <rev>           Dispatcher only. Server sends the approved scope instead of --task.
  --task <prompt|->                      Initial task prompt (use \`-\` to read from stdin)
  --client codex|claude|agy|pi|opencode|kimi|omp|mcode
                                         Harness client (defaults to mission/system default)
  --model <name>                         Model name (check \`muho models ls\`)
  --effort <level>                       Reasoning effort (e.g. low|medium|high|xhigh)
  --worktree                             Create an isolated git worktree for this child
  --node-role normal|review              Node role (use \`review\` for independent verification)
  --lifecycle ephemeral|normal           Task lifecycle (default: ephemeral for one-off tasks)
  --tag <t>                              Custom hc tag (default: <node_id>)
  --space <s>                            Custom hc space (default: mission space)
`;
  }
  if (cmd === 'spawn-terminal') {
    return `Usage: muho spawn-terminal <node_id> [options]

Spawns a managed Pure Terminal child node (agent: null, keep=true) attached under your node.
The startup \`--cmd\` is persisted in mission.yaml so later restarts automatically re-run it.

Options:
  --machine <m>                          Target machine (default: parent node's machine)
  --workspace <path>                     Explicit working directory (use this when launching in a target repo, e.g. ~/delivery/app)
  --inherit-workspace                    Inherit parent node's effective workspace (do NOT combine with --workspace)
  --cmd <shell_command>                  Command to execute inside the new terminal (persisted for future restarts)
  --tag <t>                              Custom hc tag (default: <node_id>)
  --replace                              If <node_id> already exists as a managed Pure Terminal in your subtree, update & restart it in-place

Tip: Manage the terminal afterwards with \`muho terminal read|exec|restart|rm <node_id>\`.
`;
  }
  if (cmd === 'terminal') {
    if (sub === 'exec') {
      return `Usage: muho terminal exec <node_id> <shell_command|-> [-m <id>]

Executes raw shell input directly in a live Pure Terminal node (agent: null) without XML message envelopes.
Pass \`-\` as <shell_command> to read multi-line commands from stdin.
Note: Only applies to Pure Terminal nodes; use \`muho send\` for Agent nodes.
Tip: Avoid bare \`set -e\` in an interactive Pure Terminal shell—wrap multi-step commands in \`(set -e; ...)\` so a non-zero exit does not terminate the shell.
`;
    }
    if (sub === 'restart') {
      return `Usage: muho terminal restart <node_id> [-m <id>] [--cmd <shell_command>] [--workspace <path>]

Restarts a managed Pure Terminal node in-place (re-running its saved \`cmd\`, or updating it if \`--cmd\` is passed).
In Node mode, scoped to child/descendant Pure Terminal nodes in your subtree (or any Pure Terminal for dispatcher).
`;
    }
    if (sub === 'rm') {
      return `Usage: muho terminal rm <node_id> [-m <id>] [--keep-terminal]

Removes a Pure Terminal node from the Mission (killing its managed PTY unless \`--keep-terminal\` is passed;
adopted external terminals are cleanly detached without killing).
${promotionHelp}
In Node mode, scoped to child/descendant Pure Terminal nodes in your subtree (or any Pure Terminal for dispatcher).
`;
    }
    return `Usage:
  muho terminal read <node_id> [-m <id>] [--lines <n>]
  muho terminal exec <node_id> <shell_command|-> [-m <id>]
  muho terminal restart <node_id> [-m <id>] [--cmd <shell_command>] [--workspace <path>]
  muho terminal rm <node_id> [-m <id>] [--keep-terminal]

Run \`muho terminal <subcommand> --help\` for details.
`;
  }
  if (cmd === 'session') {
    return `Usage: muho session read <node_or_session_id> [-m <id>] [--tail <n>]

Options:
  --tail <n>                             Number of recent normalized turns to return (default: 10)
`;
  }
  if (cmd === 'kanban') {
    const commands = isNodeMode
      ? `muho kanban review <id> --revision <rev> --request <request> --verdict approved|needs_info|needs_human|rejected --evidence <text> [--scope <text>] [--acceptance <text>] [--question <text>]
  muho kanban return <id> --claim <id> --reason <text>
  muho kanban dispatch <id> --revision <rev> --to <node>
  Only the designated reviewer may submit. Approval requires scope and acceptance. needs_human requires a question. Only Dispatcher may dispatch.`
      : `muho kanban request <id> --revision <rev> --reviewer <node> [-m <id>]
  muho kanban authorize <id> --revision <rev> --request <request> [-m <id>]
  muho kanban withdraw <id> --revision <rev> [-m <id>]
  muho kanban release <id> --revision <rev> --claim <claim_id> --verification <verified result> [-m <id>]`;
    if (
      sub &&
      ['return', 'review', 'dispatch', 'request', 'authorize', 'withdraw', 'release'].includes(sub)
    ) {
      return (
        'Use muho kanban ls --json for requirement.revision, request and claim.\n  ' + commands
      );
    }
    if (sub === 'upsert') {
      return `Usage: muho kanban upsert [<card_id>] --title <text> [options]

Options:
  --title <text>                         Card title (required when creating a new card)
  --status backlog|todo|running|review|done
                                         Card column (use \`backlog\` for drafts; \`todo\` plans work pending independent review and Operator authorization)
  --priority P0|P1|P2                    Priority level (only P0, P1, P2 are valid)
  --assignee <node_id>                   Assigned node ID
  --complexity low|medium|high           Estimated complexity for model selection
  --t-machine <m>                        Target execution machine
  --t-workspace <path>                   Target execution workspace path
  --depends-on KB-01,KB-02               Comma-separated upstream card IDs (acyclic DAG)
  --acceptance-type dispatcher_quick|review_agent|ask_human
                                         Acceptance gate type
  --acceptance-criteria <text>           Verifiable acceptance criteria (commands/paths/metrics)
  --lifecycle ephemeral|normal           Node lifecycle after card completion
  --field k=v                            Custom schema field value (repeatable)
  --artifact <path>                      Linked artifact path (repeatable)
  --version <n>                          Expected card version for optimistic locking
`;
    }
    if (sub === 'ls') {
      return `Usage: muho kanban ls [-m <id>] [--status <s>] [--assignee <node_id>] [--field k=v]...
`;
    }
    if (sub === 'schema') {
      return `Usage:
  muho kanban schema show [-m <id>]
  muho kanban schema add-field <name> --type text|enum [--values a,b,c] [--default <val>] [-m <id>]
`;
    }
    return `Usage:
  muho kanban ls [-m <id>] [--status <s>] [--assignee <node_id>] [--field k=v]...
  ${commands}
  muho kanban upsert [<card_id>] --title <text> [--status backlog|todo|running|review|done] [--priority P0|P1|P2] ...
  muho kanban schema show [-m <id>]
  muho kanban schema add-field <name> --type text|enum [--values a,b,c] [-m <id>]

Run \`muho kanban upsert --help\` for all scheduling & acceptance flags.
`;
  }
  if (cmd === 'shared') {
    return `Usage:
  muho shared ls [subdir] [-m <id>]
  muho shared read <rel_path> [-m <id>] [--offset <line>] [--limit <lines>]
  muho shared write <rel_path> <content|-> [-m <id>] [--mode overwrite|append|create_only] [--sha256 <hex>]
  muho shared stage <rel_path> --dest <dir> [-m <id>]
`;
  }
  if (cmd === 'models') {
    return isNodeMode
      ? `Usage: muho models ls [--json]
`
      : `Usage:
  muho models ls [--json]
  muho models add <id> --client codex|claude|agy|pi|opencode|kimi|omp|mcode --model <name> [--effort <lvl>] --desc <text>
  muho models rm <id>
`;
  }
  if (cmd === 'glossary') {
    return isNodeMode
      ? `Usage:
  muho glossary search <query> [--mission-only] [--limit <n>] [--json]
  muho glossary ls [--mission-only] [--limit <n>] [--json]
  muho glossary get <term> [--json]

Searches the Mission & Global terminology glossary (also mirrored to \`shared/glossary.md\`).
`
      : `Usage:
  muho glossary search <query> [-m <id>] [--mission-only] [--limit <n>] [--json]
  muho glossary ls [-m <id>] [--scope all|mission|global] [--status done|basket|all] [--json]
  muho glossary get <term> [-m <id>] [--json]
  muho glossary add <term> [-m <id>] [--global] [--context <text>] [--note <text>] [--summary <s>] [--meaning <m>] [--example <e>] [--tag <t>]...
  muho glossary explain [-m <id>] [--id <item_id>]... [--client <c>] [--model <m>] [--effort <lvl>] [--json]

Manages the Muho Glossary basket and user-revisable Mission/Global terminology knowledge base.
`;
  }
  if (cmd === 'machine' && !isNodeMode) {
    return `Usage:
  muho machine ls [--refresh] [--json]
  muho machine add [target] [--via <cmd>] [--name <name>] [--session <s>] [--temp] [--install] [--no-sync] [--json]
  muho machine connect <machine> [--json]
  muho machine rename <machine> <new_name> [--no-update-refs] [--json]
  muho machine update-hc <machine> [--json]
  muho machine rm <machine> [--force] [--json]
  muho machine info <machine> [--refresh] [--limit <n>] [--json]

Manages hc machines (hub + remotes): list, add, reconnect, rename, update remote hc, remove, and inspect hardware/process telemetry (Operator-only).
`;
  }
  if (cmd === 'skill' && !isNodeMode) {
    return `Usage:
  muho skill ls [--refresh] [--json]
  muho skill add <git-url-or-local-path> [--subpath <dir>] [--ref <branch>] [--name <id>] [--overwrite] [--no-sync]
  muho skill update [skill_id] [--no-sync]
  muho skill sync [--machine <m>] [--skill <id>] [--force]
  muho skill rm <skill_id> [--no-sync]

Manages curated global Skills on the hub ($MUHO_HOME/skills/) and syncs them across hc machines and Harness skill directories (Operator-only, ADR-0009).
`;
  }
  if (cmd === 'node') {
    if (isNodeMode || sub === 'archive') {
      return `Usage: muho node archive <node_id> [-m <id>] [--title <t>] [--summary <s>] [--tag <t>]... [--tags a,b] [--drop-worktree]

Archives a finished Agent session (in Node mode, scoped to self, descendants, or dispatcher).
${promotionHelp}
`;
    }
    if (sub === 'adopt') {
      return `Usage:
  muho node adopt <hc_address> [node_id] [-m <id>] [options]
  muho node adopt --plan <file|-> [-m <id>] [--bootstrap]
  muho node adopt --space <space> [--machine <m>] [--tag <query>]... [-m <id>] [options]

Adopts existing live hc / Herdr terminals into a Mission with zero restart and without modifying
Herdr Space/Tab placement. Automatically detects running Harness Agents (codex, claude, agy, pi,
opencode, kimi, omp, mcode) vs Pure Terminals (e.g. bun/uvicorn/zsh).

Options:
  --parent <pid>                         Parent node ID in Mission topology
  --client auto|codex|claude|agy|pi|opencode|kimi|omp|mcode|none
                                         Override detected agent client (default: auto; use \`none\` for Pure Terminal)
  --role <text>                          Role description for adopted Agent nodes
  --node-role normal|dispatcher|review   Node role classification
  --workspace <path>                     Override detected workspace path (defaults to foreground cwd)
  --space <s>                            Herdr Space filter (batch mode) or Mission space label (single mode)
  --tag <text>                           Tag/title substring filter (batch mode, repeatable) or tag label (single mode)
  --desc <text>                          Node description
  --plan <file|->                        JSON array (or { terminals: [...] }) for atomic multi-node topology adoption
  --bootstrap                            Enqueue a non-interrupting <muho_msg> teaching adopted Agents to use \`muho --as <mission>/<node>\`
`;
    }
    if (sub === 'edit') {
      return `Usage: muho node edit <node_id> [-m <id>] [options]

Updates node topology or metadata in mission.yaml and hot-updates hc labels.

Options:
  --name <text|none>                     Updated display name (use \`none\` to clear and fall back to node ID)
  --parent <pid|none>                    New parent node ID (use \`none\` to promote to root)
  --role <text>                          Updated agent role
  --desc <text>                          Updated description
  --space <s>                            Updated hc space label
  --tag <t>                              Updated hc tag label
  --workspace <path>                     Updated workspace path
  --restart                              Restart node PTY after applying changes
`;
    }
    return `Usage:
  muho node ls [-m <id>]
  muho node add <id> --machine <m> --workspace <path> [--name <text>] [--parent <p>] [--client codex|claude|agy|pi|opencode|kimi|omp|mcode|none] [--model <m>] [--effort <lvl>] [--worktree] [--inherit-workspace] [--role <r>] [--desc <d>] [--spawn-machines self|all|m1,m2]
  muho node edit <id> [-m <id>] [--name <text|none>] [--parent <p|none>] [--role <r>] [--desc <d>] [--space <s>] [--tag <t>]
  muho node adopt <hc_address> [node_id] | --plan <file|-> | --space <s> [--tag <q>]... [-m <id>] [--bootstrap]
  muho node rm <id> [-m <id>] [--kill-terminal]
  muho node resume <id> [-m <id>]
  muho node attach <id> [-m <id>] [--observe]
  muho node archive <id> [-m <id>] [--title <t>] [--summary <s>] [--tag <t>]... [--drop-worktree]

${promotionHelp}
`;
  }
  if (cmd === 'mission' && !isNodeMode) {
    return `Usage:
  muho mission ls [--archived]
  muho mission archive <id>    Hide Mission and pause scheduling and auto-resume. Terminals keep running.
  muho mission restore <id>    Restore the Mission with its previous settings.
                              Both commands require a human Operator.
  muho mission show [-m <id>]
  muho mission create <id> [--name <name>] [--template general|research] [--bg <text|->]
  muho mission create --from-file <mission.yaml>  (set mission.template in YAML, default general)
  muho mission edit [-m <id>] [--name <name>] [--template general|research] [--bg <text|->] [--scheduler-enabled true|false] [--max-concurrent <n>] [--max-rework <n>] [--recovery-auto-resume true|false] [--max-resume-attempts <n>] [--dispatcher-node <id>] [--notify-nodes]
  muho mission rm <id> [--keep-terminals] [--no-archive-sessions] [--purge-files]
`;
  }
  if (cmd === 'archive' && !isNodeMode) {
    return `Usage:
  muho archive ls [-m <id>|--all] [--q <keyword>] [--client <c>] [--tag <t>]
  muho archive show <archive_id> [--tail 20]
  muho archive restore <archive_id> [--mission <id>] [--node-id <new_id>] [--parent <p>] [--machine <m>] [--workspace <path>] [--client <c>] [--fallback-bootstrap]
  muho archive rm <archive_id>
`;
  }
  if (cmd === 'inbox' && !isNodeMode) {
    return `Usage:
  muho inbox ls [-m <id> | --all-missions] [--all]
  muho inbox resolve <item_id> <reply|-> [-m <id>]
`;
  }
  if (cmd === 'message' && !isNodeMode) {
    return `Usage:
  muho message cancel <message_id> [-m <id>]

Cancel a pending or queued message before it is written to the target node PTY.
`;
  }
  if (cmd === 'superagent' && !isNodeMode) {
    return `Usage:
  muho superagent status
  muho superagent task list
  muho superagent task route|context|verify|progress|cancel <JSON|->
    Router route: {entryId, goal, acceptance, missionId or project, cardId?, nodeId?, preferredNode?, machine?, workspace?, write?, fresh?, separate?, client?, key?, artifacts?, dependsOn?}
    Router context: {entryId}. Router verify/progress: {roundId,conclusion,evidence,coveredEntryIds} (coverage required for verify).
    Operator cancel: {roundId} before delivery.
  muho superagent send <message|-> [--focus-mission <id>] [--focus-node <nid>] [--reply-to <entry_id>] [--idempotency-key <key>]
  muho superagent history [--search <query>] [--around <entry_id>] [--recent <n>]
  muho superagent rotate [--summary <text|->]
    Switch sessions when idle. Recall is automatic. --summary appends an explicit note to MEMORY.md.

Control and query the persistent Global SuperAgent Router (Operator Mode only).
Status --json includes Feishu connection and delivery counts. Configure feishu.json on the Server.
`;
  }
  if (cmd === 'hc' && !isNodeMode) {
    return `Usage:
  muho hc ls [--machine <m>] [--space <s>] [--tag <query>] [--unmanaged]
  muho hc check-update [--force]
  muho hc update [--version <X.Y.Z>] [--sync-remotes]
  muho hc restart

Manage local and remote hc-core runtime without stopping running terminals.
`;
  }
  if (cmd === 'reconcile' && !isNodeMode) {
    return `Usage: muho reconcile [-m <id>] [--dry-run|--apply] [--respawn-stopped]
`;
  }
  if (cmd === 'sync' && !isNodeMode) {
    return `Usage: muho sync [-m <id>] [--push-cli]
`;
  }
  if (cmd === 'status' && !isNodeMode) {
    return `Usage: muho status [-m <id>]
`;
  }
  if (cmd === 'update' && !isNodeMode) {
    return `Usage:
  muho update --check [--force]       Check GitHub Releases for a newer Muho version
  muho update [--restart]             Download, verify SHA-256, and stage the latest Muho release
                                      (pass --restart to restart Daemon immediately after installation)
`;
  }

  if (cmd === 'daemon' && !isNodeMode) {
    return `Usage:
  muho daemon status    Show running Muho Daemon version, runtime mode, PID, uptime, and hc-core status
  muho daemon restart   Gracefully restart Muho Daemon without interrupting running hc terminals
`;
  }

  if (cmd === 'version') {
    return `Usage: muho version [--json]
Show Muho CLI version and (if running) local Daemon & hc-core versions.
`;
  }

  if (cmd === 'serve' && !isNodeMode) {
    return `Usage: muho serve [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--web-dist <dir>] [--headless] [--allow-insecure-bind] [--allow-insecure-http] [--display-name <name>]

Options:
  --headless              Disable local OS GUI fallbacks (osascript, /api/ui/open, /api/ui/clipboard)
  --allow-insecure-bind   Explicitly permit binding to 0.0.0.0 (refused by default)
  --allow-insecure-http   Explicitly permit plaintext HTTP pairing outside loopback/Tailscale
  --display-name <name>   Override canonical display name stored in identity.json
`;
  }

  if (cmd === 'server' && !isNodeMode) {
    return `Usage:
  muho server ls                                                    List configured Server Profiles (* = active)
  muho server add <id> --ssh-host <host> [--remote-port 3721] [--name <n>] [--use]
  muho server add <id> --pair <muho-pair://...> [--name <n>] [--use]
  muho server add <id> --url <url> --token <token> [--tls-sha256 <hex>] [--name <n>] [--use]
  muho server use <id>                                              Switch default CLI Server Profile
  muho server rm <id>                                               Remove a remote Server Profile & local token
  muho server info [-S <id>]                                        Inspect target Server canonical identity & status
  muho server pair [--public-url <url>] [--tls-sha256 <hex>] [-S <id>]
  muho server token ls | create --name <n> [--client-machine-id <m>] | revoke <token_id>
  muho server install-service [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--write]
    Writes a launchd, systemd, or Windows PowerShell logon task template with --write.

Pass --server <id> (or -S <id> / MUHO_SERVER=<id>) to target any Operator command at a specific Muho Server.
`;
  }

  if (cmd === 'port' && !isNodeMode) {
    return `Usage:
  muho [--server <id>] port listening [--machine <name>] [--json]
      List loopback listening TCP ports on the target Muho Server (default: local) or downstream hc Execution Machine.
  muho [--server <id>] port forward <remote_port> [--local <local_port>] [--machine <name>] [--json]
      Forward a remote Server (Layer 2) or downstream Execution Machine (Layer 3) loopback port to http://localhost:<local_port>.

Options:
  --server, -S <id>       Target Muho Server Profile (from \`muho server ls\`)
  --machine <name>        Target Execution Machine under the Muho Server (default: local = Server host)
  --local <port>          Preferred local loopback port (defaults to <remote_port>; auto-reassigns on conflict)
  --json                  Output structured JSON

Examples:
  muho -S mac-mini port listening
  muho -S mac-mini port forward 5173
  muho -S mac-mini port forward 6006 --machine gpu-box --local 16006
`;
  }
  return null;
}

/**
 * Unauthenticated liveness probe for a local tunnel port (STRIDE H-07):
 * NEVER sends `Authorization: Bearer` while probing a localhost port so an unrelated local listener
 * occupying a deterministic port can never harvest the client_token.
 */
async function probeMuhoEndpointWithoutToken(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${url.replace(/\/$/, '')}/api/ui/system/info`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.status === 200) return true;
    if (res.status === 401) {
      const json = (await res.json().catch(() => null)) as { error?: { kind?: string } } | null;
      return json?.error?.kind === 'unauthorized';
    }
    return false;
  } catch {
    return false;
  }
}

async function isSshControlMasterAlive(controlPath: string, sshHost: string): Promise<boolean> {
  try {
    const proc = Bun.spawn(
      ['ssh', '-O', 'check', '-S', controlPath, '-o', 'BatchMode=yes', '--', sshHost],
      { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
    );
    return (await proc.exited) === 0;
  } catch {
    return false;
  }
}

async function ensureCliSshTunnel(
  muhoHome: string,
  profile: ServerProfile,
  _token: string | null,
): Promise<string> {
  if (!profile.transport || profile.transport.mode !== 'ssh-tunnel') {
    throw new Error(`Server "${profile.id}" is not configured for ssh-tunnel transport`);
  }
  const existing = findLiveTunnelForServer(muhoHome, profile.id);
  if (existing) {
    const candidateUrl = `http://127.0.0.1:${existing.local_port}`;
    if (await probeMuhoEndpointWithoutToken(candidateUrl)) {
      return candidateUrl;
    }
  }
  const remotePort = profile.transport.remote_port ?? 3721;
  const sshHost = validateSshHost(profile.transport.ssh_host);
  const windows = process.platform === 'win32';
  const controlPath = windows ? null : privateSshControlPath(muhoHome, profile.id);
  const localPort = deterministicPortForServer(`cli:${profile.id}`, 48200, 1000);
  const candidateUrl = `http://127.0.0.1:${localPort}`;
  // Only reuse the deterministic port when our own private SSH ControlMaster socket is verified live.
  if (
    controlPath &&
    (await isSshControlMasterAlive(controlPath, sshHost)) &&
    (await probeMuhoEndpointWithoutToken(candidateUrl))
  ) {
    return candidateUrl;
  }
  const controlArgs = controlPath
    ? [
        '-f',
        '-o',
        'ControlMaster=auto',
        '-o',
        'ControlPersist=5m',
        '-o',
        `ControlPath=${controlPath}`,
      ]
    : [];
  const tryBindPort = async (port: number): Promise<{ ok: boolean; errText: string }> => {
    const proc = Bun.spawn(
      [
        'ssh',
        ...controlArgs,
        '-N',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=8',
        '-o',
        'ServerAliveInterval=10',
        '-o',
        'ServerAliveCountMax=2',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ForwardX11=no',
        '-o',
        'PermitLocalCommand=no',
        '-o',
        'Tunnel=no',
        '-L',
        `127.0.0.1:${port}:127.0.0.1:${remotePort}`,
        '--',
        sshHost,
      ],
      { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
    );
    const stderr = new Response(proc.stderr).text();
    if (windows) {
      // Windows OpenSSH lacks fork and ControlMaster. Own the forward for this CLI invocation.
      const stop = () => proc.kill();
      process.once('exit', stop);
      void proc.exited.then(() => process.off('exit', stop));
      const deadline = Date.now() + 10_000;
      while (proc.exitCode === null && Date.now() < deadline) {
        if (await probeMuhoEndpointWithoutToken(`http://127.0.0.1:${port}`)) {
          return { ok: true, errText: '' };
        }
        await Bun.sleep(100);
      }
      if (proc.exitCode === null) stop();
    }
    const [code, errText] = await Promise.all([proc.exited, stderr]);
    return { ok: code === 0, errText: errText.trim() || `exit code ${code}` };
  };

  const firstTry = await tryBindPort(localPort);
  if (firstTry.ok) return candidateUrl;

  // Fallback to a fresh ephemeral port if deterministic port was occupied by an unrelated process
  if (/address already in use|cannot listen to port/i.test(firstTry.errText)) {
    const fallbackPort = 49200 + Math.floor(Math.random() * 10000);
    const secondTry = await tryBindPort(fallbackPort);
    if (secondTry.ok) return `http://127.0.0.1:${fallbackPort}`;
    throw new Error(`Failed to open SSH tunnel to ${sshHost}: ${secondTry.errText}`);
  }
  throw new Error(`Failed to open SSH tunnel to ${sshHost}: ${firstTry.errText}`);
}

async function resolveOperatorServerTarget(
  muhoHome: string,
  env: Record<string, string | undefined>,
  explicitServer?: string,
  options?: { allowStartTunnel?: boolean },
): Promise<{ id: string; url: string; token: string | null; tlsSha256?: string | null } | null> {
  if (env.MUHO_NODE_TOKEN?.trim()) return null;
  const cfg = loadServersConfig(muhoHome);
  const requestedId = explicitServer?.trim() || env.MUHO_SERVER?.trim() || cfg.active_server || 'local';
  if (requestedId === 'local') return null;

  const profile = cfg.servers.find((s) => s.id === requestedId);
  if (!profile) {
    throw new Error(`Server profile "${requestedId}" not found in ${join(muhoHome, 'servers.yaml')}`);
  }
  if (profile.kind === 'local' || !profile.transport) return null;

  const creds = loadServerCredentials(muhoHome);
  const token = profile.credential_ref ? (creds[profile.credential_ref] ?? null) : null;

  if (profile.transport.mode === 'direct') {
    return {
      id: profile.id,
      url: profile.transport.url.replace(/\/$/, ''),
      token,
      tlsSha256: profile.transport.tls_sha256 ?? null,
    };
  }

  if (options?.allowStartTunnel === false) {
    const existing = findLiveTunnelForServer(muhoHome, profile.id);
    if (existing) {
      return { id: profile.id, url: `http://127.0.0.1:${existing.local_port}`, token };
    }
    return {
      id: profile.id,
      url: `http://127.0.0.1:${deterministicPortForServer(`cli:${profile.id}`, 48200, 1000)}`,
      token,
    };
  }

  const tunnelUrl = await ensureCliSshTunnel(muhoHome, profile, token);
  return { id: profile.id, url: tunnelUrl, token };
}

/**
 * Unified `muho` CLI command runner implementing Group A (Operator) and Group B
 * (Operator & Managed Node) per docs/architecture/07-cli-spec.md.
 */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const parsed = parseArgv(argv);
  const cmd = parsed.positionals[0];
  const jsonMode = boolFlag(parsed.flags, 'json') || !io.isTty;
  const muhoHome = resolveMuhoHome(io.env);
  const asIdentity = strFlag(parsed.flags, 'as');
  let effectiveEnv: Record<string, string | undefined> = io.env;

  if (asIdentity) {
    if (io.env.MUHO_NODE_TOKEN?.trim()) {
      emitError(io, 'forbidden', 'Managed nodes cannot use --as to assume another node identity');
      return CLI_EXIT_CODES.FORBIDDEN;
    }
    const parts = asIdentity.split('/');
    if (
      parts.length !== 2 ||
      !/^[a-zA-Z0-9_-]+$/.test(parts[0]) ||
      !/^[a-zA-Z0-9_-]+$/.test(parts[1])
    ) {
      emitError(
        io,
        'invalid_args',
        `Invalid --as identity "${asIdentity}"`,
        'Expected format: --as <mission_id>/<node_id>',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }
    const [asMission, asNode] = parts;
    const envPath = join(muhoHome, 'node-env', asMission, `${asNode}.env`);
    if (!existsSync(envPath)) {
      emitError(
        io,
        'not_found',
        `Node identity file not found for "${asMission}/${asNode}"`,
        'Ensure the node has been adopted as an Agent node in this Muho home',
      );
      return CLI_EXIT_CODES.NOT_FOUND;
    }
    const loaded = parseSimpleEnvFile(readFileSync(envPath, 'utf8'));
    if (!loaded.MUHO_NODE_TOKEN) {
      emitError(io, 'not_found', `Node identity file "${envPath}" is missing MUHO_NODE_TOKEN`);
      return CLI_EXIT_CODES.NOT_FOUND;
    }
    effectiveEnv = {
      ...io.env,
      ...loaded,
      MUHO_MISSION: loaded.MUHO_MISSION ?? asMission,
      MUHO_NODE: loaded.MUHO_NODE ?? asNode,
    };
  }

  const isNodeMode = Boolean(effectiveEnv.MUHO_NODE_TOKEN);
  const wantsHelp = boolFlag(parsed.flags, 'h', 'help');

  if (!cmd || cmd === 'help') {
    const targetCmd = cmd === 'help' ? parsed.positionals[1] : undefined;
    const targetSub = cmd === 'help' ? parsed.positionals[2] : undefined;
    const subHelp = targetCmd ? formatSubcommandHelp(targetCmd, targetSub, isNodeMode) : null;
    io.stdout(
      subHelp ??
        formatRootHelp({
          isNodeMode,
          missionId: effectiveEnv.MUHO_MISSION,
          nodeId: effectiveEnv.MUHO_NODE,
        }),
    );
    return CLI_EXIT_CODES.OK;
  }

  if (wantsHelp) {
    const subHelp = formatSubcommandHelp(cmd, parsed.positionals[1], isNodeMode);
    if (subHelp) {
      io.stdout(subHelp);
      return CLI_EXIT_CODES.OK;
    }
    io.stdout(
      formatRootHelp({
        isNodeMode,
        missionId: effectiveEnv.MUHO_MISSION,
        nodeId: effectiveEnv.MUHO_NODE,
      }),
    );
    return CLI_EXIT_CODES.OK;
  }

  const explicitServer = strFlag(parsed.flags, 'S', 'server');
  const localProfileManagementCmd =
    !isNodeMode &&
    cmd === 'server' &&
    ['ls', 'add', 'use', 'rm', 'install-service'].includes(parsed.positionals[1] ?? '');

  let resolvedServer: {
    id: string;
    url: string;
    token: string | null;
    tlsSha256?: string | null;
  } | null = null;
  const skipProfileResolution =
    isNodeMode ||
    cmd === 'serve' ||
    localProfileManagementCmd ||
    (!explicitServer && Boolean(effectiveEnv.MUHO_HUB_URL?.trim() || effectiveEnv.MUHO_HUB_SOCK?.trim()));
  if (!skipProfileResolution) {
    try {
      resolvedServer = await resolveOperatorServerTarget(muhoHome, effectiveEnv, explicitServer, {
        allowStartTunnel: cmd !== 'whoami',
      });
    } catch (err) {
      emitError(
        io,
        'not_found',
        err instanceof Error ? err.message : String(err),
        'Run `muho server ls` to inspect configured Server Profiles',
      );
      return CLI_EXIT_CODES.NOT_FOUND;
    }
  }

  const daemonInfo = loadLocalDaemonInfo(muhoHome);
  const ctx = resolveCliContext({
    explicitMission: strFlag(parsed.flags, 'm', 'mission'),
    explicitServer,
    cwd: io.cwd,
    env: effectiveEnv,
    daemonInfo,
    resolvedServer,
  });

  if ('origin-entry-id' in parsed.flags) {
    if (!ctx.isSuperAgent) {
      emitError(io, 'forbidden', 'Only the SuperAgent Router may specify origins');
      return CLI_EXIT_CODES.FORBIDDEN;
    }
    const origins = listFlag(parsed.flags, 'origin-entry-id');
    if (!origins.length || origins.some((id) => !/^[a-zA-Z0-9_-]+$/.test(id))) {
      emitError(io, 'invalid_args', 'Expected --origin-entry-id <entry_id> for each covered input');
      return CLI_EXIT_CODES.INVALID_ARGS;
    }
    ctx.originEntryIds = origins;
  }
  if ('idempotency-key' in parsed.flags && !strFlag(parsed.flags, 'idempotency-key')?.trim()) {
    emitError(io, 'invalid_args', 'Expected --idempotency-key <key>');
    return CLI_EXIT_CODES.INVALID_ARGS;
  }

  if (cmd === 'whoami') {
    io.stdout(`${JSON.stringify(ctx, null, 2)}\n`);
    return CLI_EXIT_CODES.OK;
  }

  // Enforce strict Node mode boundary: Group A commands return exit code 4 (forbidden)
  // Exception: `muho node archive` is permitted in Node mode (scoped server-side to self/children/dispatcher)
  const isNodeArchiveInNodeMode =
    ctx.mode === 'node' && cmd === 'node' && parsed.positionals[1] === 'archive';
  if (ctx.mode === 'node' && GROUP_A_COMMANDS.has(cmd) && !isNodeArchiveInNodeMode) {
    emitError(
      io,
      'forbidden',
      `Command "${cmd}" is restricted to Operator mode and forbidden inside a managed Node`,
      'Use Managed Node commands (context, models, send, ask-human, delegate, spawn-terminal, terminal, session, kanban, shared, node archive). Run `muho --help` for details.',
    );
    return CLI_EXIT_CODES.FORBIDDEN;
  }

  if (cmd === 'serve') {
    const portStr = strFlag(parsed.flags, 'port');
    const port = portStr !== undefined ? Number.parseInt(portStr, 10) : 3721;
    const host = strFlag(parsed.flags, 'host') ?? '127.0.0.1';
    const publicHubUrl = strFlag(parsed.flags, 'public-url');
    const headless = boolFlag(parsed.flags, 'headless');
    const allowInsecureBind = boolFlag(parsed.flags, 'allow-insecure-bind');
    const allowInsecureHttpPairing = boolFlag(parsed.flags, 'allow-insecure-http');
    const displayName = strFlag(parsed.flags, 'display-name');
    const waitPidRaw = strFlag(parsed.flags, 'wait-pid');
    const waitPid = waitPidRaw ? Number.parseInt(waitPidRaw, 10) : Number.NaN;
    if (Number.isInteger(waitPid) && waitPid > 0 && waitPid !== process.pid) {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        try {
          process.kill(waitPid, 0);
          await new Promise((r) => setTimeout(r, 100));
        } catch {
          break;
        }
      }
    }
    const webDistFlag = strFlag(parsed.flags, 'web-dist') ?? io.env.MUHO_WEB_DIST;
    const webDistCandidates = [
      ...(webDistFlag ? [resolve(webDistFlag)] : []),
      ...(process.platform === 'win32' ? [resolve(dirname(process.execPath), 'web-dist')] : []),
      resolve(muhoHome, 'web-dist'),
      resolve(dirname(process.execPath), '..', 'Resources', 'web-dist'),
      resolve(io.cwd, 'apps', 'web', 'dist'),
      resolve(import.meta.dir, '..', '..', '..', 'apps', 'web', 'dist'),
    ];
    const webDistDir = webDistCandidates.find((p) => existsSync(p));
    const runtimeMode = detectRuntimeMode(io.env, process.execPath, process.argv);
    const hc = new HcConnectClient();
    let restartExitCode: number | null = null;
    let resolveServeStop: (() => void) | null = null;

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      host,
      port,
      publicHubUrl,
      webDistDir,
      runtimeMode,
      headless,
      allowInsecureBind,
      allowInsecureHttpPairing,
      displayName,
      onRestartRequested: async () => {
        await daemon.stop().catch(() => {});
        await hc.close().catch(() => {});
        const hasSupervisor =
          runtimeMode === 'desktop_sidecar' && hasLiveDesktopSupervisor(io.env, process.ppid);
        if (hasSupervisor) {
          restartExitCode = MUHO_RESTART_EXIT_CODE;
          resolveServeStop?.();
          return;
        }
        if (runtimeMode === 'supervised') {
          restartExitCode = 0;
          resolveServeStop?.();
          return;
        }
        // standalone_binary, dev_source, or orphaned desktop_sidecar:
        // spawn a detached relay process waiting on current PID so restart always
        // brings up the latest binary/source instead of leaving the server dead.
        const detachedFromSupervisor = runtimeMode === 'desktop_sidecar';
        if (detachedFromSupervisor) {
          io.stderr(
            '[muho] Orphaned desktop_sidecar detected (supervisor missing); falling back to self-relay restart.\n',
          );
        }
        const nextArgs = buildSelfRelayArgs(process.argv, runtimeMode, process.execPath, process.pid);
        const relayEnv = buildSelfRelayEnv(io.env, detachedFromSupervisor);
        const child = spawn(process.execPath, nextArgs, {
          cwd: io.cwd,
          env: relayEnv as NodeJS.ProcessEnv,
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
        restartExitCode = 0;
        resolveServeStop?.();
      },
    });
    const info = await daemon.start(port);
    const loginUrl = `${info.url}/?bootstrap=${info.bootstrapCode}`;
    io.stdout(
      jsonMode
        ? `${JSON.stringify({ ...info, loginUrl })}\n`
        : `Muho Central Daemon running at ${info.url}\nWeb Workbench one-time login: ${loginUrl}\nMUHO_HOME: ${muhoHome}\n`,
    );
    // Keep serving until SIGINT/SIGTERM or graceful restart
    await new Promise<void>((resolveStop) => {
      resolveServeStop = resolveStop;
      const stop = () => {
        void daemon
          .stop()
          .then(() => hc.close().catch(() => {}))
          .finally(resolveStop);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      if (process.platform === 'win32' && runtimeMode === 'desktop_sidecar' && io.env.MUHO_SUPERVISOR_PID) {
        process.stdin.once('end', stop);
        process.stdin.resume();
      }
    });
    return restartExitCode ?? CLI_EXIT_CODES.OK;
  }

  if (cmd === 'version') {
    const build = getMuhoBuildInfo(io.env);
    const cliRuntimeMode = detectRuntimeMode(io.env, process.execPath, process.argv);
    let daemonInfo: Record<string, unknown> | null = null;
    let hcVersion: string | null = null;
    try {
      const [{ data: sysData }, { data: healthData }] = await Promise.all([
        apiRequest(ctx, 'GET', '/api/ui/system/info'),
        apiRequest(ctx, 'GET', '/api/ui/health'),
      ]);
      daemonInfo = sysData as Record<string, unknown>;
      hcVersion =
        ((healthData as { hc?: { version?: string } | null }).hc?.version as string | undefined) ??
        null;
    } catch {
      // Daemon may not be running; still print CLI version cleanly
    }
    const payload = {
      cli: {
        version: build.version,
        commitSha: build.commitSha,
        runtimeMode: cliRuntimeMode,
        platform: process.platform,
        arch: process.arch,
      },
      daemon: daemonInfo,
      hcVersion,
    };
    emitOutput(io, jsonMode, payload, () => {
      const lines = [`muho ${build.version} (${process.platform}/${process.arch}, ${cliRuntimeMode})`];
      if (daemonInfo) {
        lines.push(
          `daemon: v${daemonInfo.version} (pid=${daemonInfo.pid}, mode=${daemonInfo.runtimeMode}, url=${daemonInfo.url})`,
        );
      } else {
        lines.push('daemon: not running');
      }
      if (hcVersion) {
        lines.push(`hc-core: ${hcVersion}`);
      }
      return lines.join('\n');
    });
    return CLI_EXIT_CODES.OK;
  }

  const requireMission = (): string => {
    if (!ctx.missionId) {
      throw Object.assign(
        new Error('Mission ID required (-m <id>, MUHO_MISSION, or run inside a Mission directory)'),
        {
          kind: 'invalid_args',
          hint: 'Pass -m <mission_id> or cd into ~/.muho/missions/<id>',
        },
      );
    }
    return ctx.missionId;
  };

  try {
    // ======================== GROUP A (Operator) ========================
    if (cmd === 'update') {
      const checkOnly = boolFlag(parsed.flags, 'check');
      const force = boolFlag(parsed.flags, 'force');
      const shouldRestart = boolFlag(parsed.flags, 'restart');
      const { data: checkData } = await apiRequest(ctx, 'POST', '/api/ui/system/update/check', {
        force: force || true,
      });
      const status = checkData as {
        currentVersion: string;
        latestVersion: string | null;
        updateAvailable: boolean;
        canSelfUpdate: boolean;
        runtimeMode: string;
        release?: { htmlUrl?: string } | null;
        error?: string | null;
      };
      if (checkOnly || !status.updateAvailable || !status.canSelfUpdate) {
        emitOutput(io, jsonMode, status, () => {
          if (status.error) return `Update check error: ${status.error}`;
          if (!status.updateAvailable) {
            return `Muho is up to date (v${status.currentVersion})`;
          }
          const action = status.canSelfUpdate
            ? 'Run `muho update` to download & install.'
            : 'Install the new version manually after stopping the Server.';
          return `Update available: v${status.currentVersion} -> v${status.latestVersion}\nRelease: ${status.release?.htmlUrl ?? ''}\n${action}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      const { data: appliedData } = await apiRequest(ctx, 'POST', '/api/ui/system/update/apply', {
        wait: true,
      });
      const applied = appliedData as {
        phase: string;
        installedVersion: string | null;
        message?: string | null;
      };

      if (shouldRestart && applied.phase === 'ready_to_restart') {
        await apiRequest(ctx, 'POST', '/api/ui/system/daemon/restart', {
          reason: 'cli_update_restart',
        });
      }

      emitOutput(io, jsonMode, { ...applied, restartTriggered: shouldRestart }, () => {
        if (shouldRestart) {
          return `Muho v${applied.installedVersion ?? status.latestVersion} installed and Daemon restart triggered.`;
        }
        return `Muho v${applied.installedVersion ?? status.latestVersion} installed (100%). Run \`muho daemon restart\` when ready to switch to the new version.`;
      });
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'daemon') {
      const sub = parsed.positionals[1];
      if (sub === 'status') {
        const [{ data: sys }, { data: health }] = await Promise.all([
          apiRequest(ctx, 'GET', '/api/ui/system/info'),
          apiRequest(ctx, 'GET', '/api/ui/health'),
        ]);
        const s = sys as {
          version: string;
          runtimeMode: string;
          pid: number;
          uptimeSec: number;
          url: string;
          muhoHome: string;
        };
        const hc = (health as { hc?: { version?: string; live?: number } | null }).hc;
        emitOutput(io, jsonMode, { system: sys, hc }, () =>
          [
            `Muho Daemon v${s.version} [${s.runtimeMode}]`,
            `PID: ${s.pid}  Uptime: ${s.uptimeSec}s  URL: ${s.url}`,
            `MUHO_HOME: ${s.muhoHome}`,
            hc ? `hc-core: ${hc.version ?? 'online'} (live terminals: ${hc.live ?? 0})` : 'hc-core: offline',
          ].join('\n'),
        );
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'restart') {
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/system/daemon/restart', {
          reason: 'cli_requested',
        });
        const res = data as {
          ok: boolean;
          restarting: boolean;
          runtimeMode: string;
          oldPid: number;
          oldStartedAt: number;
        };
        // Poll until new daemon instance comes online (up to 15s)
        const deadline = Date.now() + 15_000;
        let newInfo: { pid?: number; startedAt?: number; version?: string; url?: string } | null = null;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 350));
          try {
            const refreshedServer = await resolveOperatorServerTarget(
              muhoHome,
              effectiveEnv,
              explicitServer,
            );
            const refreshed = resolveCliContext({
              explicitServer,
              cwd: io.cwd,
              env: effectiveEnv,
              daemonInfo: loadLocalDaemonInfo(muhoHome),
              resolvedServer: refreshedServer,
            });
            const { data: healthData } = await apiRequest(refreshed, 'GET', '/api/ui/health');
            const d = (healthData as { daemon?: { pid?: number; startedAt?: number; version?: string; url?: string } | null }).daemon;
            if (d && (d.pid !== res.oldPid || d.startedAt !== res.oldStartedAt)) {
              newInfo = d;
              break;
            }
          } catch {
            // Still restarting
          }
        }
        const out = { ...res, restarted: Boolean(newInfo), daemon: newInfo };
        emitOutput(io, jsonMode, out, () =>
          newInfo
            ? `Muho Daemon restarted cleanly (old pid=${res.oldPid} -> new pid=${newInfo.pid}, v${newInfo.version ?? '?'})`
            : `Muho Daemon restart initiated (old pid=${res.oldPid}), still starting up — check \`muho daemon status\``,
        );
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', 'Usage: muho daemon status | restart');
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'port') {
      const sub = parsed.positionals[1];
      const machine = (strFlag(parsed.flags, 'machine') ?? 'local').trim() || 'local';
      if (machine !== 'local' && !isValidMachineName(machine)) {
        emitError(io, 'invalid_args', `Invalid execution machine name "${machine}"`);
        return CLI_EXIT_CODES.INVALID_ARGS;
      }

      if (sub === 'listening' || sub === 'ls') {
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/ports/listening?machine=${encodeURIComponent(machine)}`,
        );
        const ports = Array.isArray(data.ports)
          ? (data.ports as Array<{
              port: number;
              processName: string;
              pid: number | null;
              addresses: string[];
            }>)
          : [];
        emitOutput(io, jsonMode, data, () => {
          if (data.supported === false) {
            return `Listening port discovery is not supported on ${machine}.`;
          }
          if (ports.length === 0) {
            return `No loopback listening ports discovered on ${ctx.serverId ?? 'local'}/${machine}.`;
          }
          return ports
            .map(
              (p) =>
                `:${p.port}\t${p.processName}${p.pid ? ` (pid ${p.pid})` : ''}\t[${(p.addresses ?? []).join(', ')}]`,
            )
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'forward') {
        const rawRemote = (parsed.positionals[2] ?? '').trim();
        if (!/^\d+$/.test(rawRemote)) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho [--server <id>] port forward <remote_port> [--local <local_port>] [--machine <name>]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const targetPort = Number.parseInt(rawRemote, 10);
        if (targetPort < 1 || targetPort > 65535) {
          emitError(io, 'invalid_args', 'Target port must be between 1 and 65535');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const rawLocal = strFlag(parsed.flags, 'local');
        let requestedLocalPort: number | undefined;
        if (rawLocal !== undefined) {
          if (!/^\d+$/.test(rawLocal.trim())) {
            emitError(io, 'invalid_args', '--local must be an integer port between 1 and 65535');
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          requestedLocalPort = Number.parseInt(rawLocal.trim(), 10);
          if (requestedLocalPort < 1 || requestedLocalPort > 65535) {
            emitError(io, 'invalid_args', '--local must be between 1 and 65535');
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
        }

        const effectiveServerId = ctx.serverId ?? 'local';
        if (effectiveServerId === 'local' && machine === 'local') {
          emitError(
            io,
            'invalid_args',
            'Cannot forward local Server port to local machine',
            'Specify --server <remote_server_id> or --machine <execution_machine>',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const hubUrl = ctx.transport.kind === 'http' ? ctx.transport.url : null;
        if (!hubUrl || !ctx.token) {
          emitError(
            io,
            'daemon_unreachable',
            'Unable to resolve Muho Server URL or Operator token',
            'Check `muho server ls` or start `muho serve`',
          );
          return CLI_EXIT_CODES.DAEMON_UNREACHABLE;
        }

        // Pre-validate remote Server health, self-loop control port, and Layer 3 machine eligibility
        const { data: healthData } = await apiRequest(ctx, 'GET', '/api/ui/health');
        const daemonPort = (healthData.daemon as { port?: number } | null | undefined)?.port ?? null;
        if (machine === 'local' && daemonPort !== null && targetPort === daemonPort) {
          emitError(io, 'forbidden', 'Refusing to forward Muho Server own control port');
          return CLI_EXIT_CODES.FORBIDDEN;
        }
        if (machine !== 'local') {
          const machines = Array.isArray(healthData.machines)
            ? (healthData.machines as Array<{
                name?: string;
                state?: string;
                target?: string | null;
                host?: string | null;
                via?: boolean;
              }>)
            : [];
          const found = machines.find((m) => m.name === machine);
          if (!found) {
            emitError(io, 'not_found', `Execution machine "${machine}" not found`);
            return CLI_EXIT_CODES.NOT_FOUND;
          }
          if (found.state !== 'connected') {
            emitError(
              io,
              'machine_offline',
              `Execution machine "${machine}" is currently ${found.state ?? 'offline'}`,
            );
            return CLI_EXIT_CODES.HC_OFFLINE;
          }
          const rawTarget = !found.via ? (found.target ?? found.host ?? null) : null;
          if (!rawTarget || !validateSshTarget(rawTarget)) {
            emitError(
              io,
              'invalid_args',
              `Execution machine "${machine}" does not expose an SSH target (Layer 3 forwarding requires SSH-backed hc machines)`,
            );
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
        }

        let authFailed = false;
        let resolveDone!: () => void;
        const done = new Promise<void>((r) => {
          resolveDone = r;
        });

        let handle: Awaited<ReturnType<typeof startCliPortForward>>;
        try {
          handle = await startCliPortForward({
            hubUrl,
            token: ctx.token,
            machine,
            targetPort,
            requestedLocalPort,
            tlsSha256: resolvedServer?.tlsSha256 ?? null,
            resolveHubUrl:
              effectiveServerId !== 'local'
                ? async () => {
                    const refreshed = await resolveOperatorServerTarget(
                      muhoHome,
                      effectiveEnv,
                      explicitServer,
                    );
                    return refreshed?.url ?? hubUrl;
                  }
                : undefined,
            onWarning: (msg) => {
              if (!jsonMode) io.stderr(`[muho port] ${msg}\n`);
            },
            onAuthError: (msg) => {
              authFailed = true;
              emitError(io, 'unauthorized', msg, 'Re-pair this server via `muho server add`');
              resolveDone();
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isTlsPin = msg.includes('TLS certificate SHA-256 pin');
          emitError(io, isTlsPin ? 'forbidden' : 'bind_failed', msg);
          return isTlsPin ? CLI_EXIT_CODES.FORBIDDEN : CLI_EXIT_CODES.INVALID_ARGS;
        }

        const payload = {
          ok: true,
          server_id: effectiveServerId,
          machine,
          target_port: targetPort,
          local_port: handle.localPort,
          url: `http://localhost:${handle.localPort}`,
          ipv6_bound: handle.ipv6Bound,
          reassigned_from: handle.reassignedFrom,
          reassigned_reason: handle.reassignedReason,
        };
        emitOutput(io, jsonMode, payload, () => {
          const note = handle.reassignedReason ? ` (${handle.reassignedReason})` : '';
          return `Forwarding ${effectiveServerId}/${machine}:${targetPort} -> http://localhost:${handle.localPort}${note}\nPress Ctrl+C to stop.`;
        });

        const onSignal = () => resolveDone();
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
        await done;
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        handle.stop();
        return authFailed ? CLI_EXIT_CODES.FORBIDDEN : CLI_EXIT_CODES.OK;
      }

      emitError(
        io,
        'invalid_args',
        'Usage: muho port listening [--machine <name>] | forward <remote_port> [--local <port>] [--machine <name>]',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'server') {
      const sub = parsed.positionals[1];

      if (sub === 'ls') {
        const cfg = loadServersConfig(muhoHome);
        emitOutput(io, jsonMode, cfg, () =>
          cfg.servers
            .map((s) => {
              const mark = s.id === cfg.active_server ? '*' : ' ';
              const via =
                s.kind === 'local'
                  ? 'local'
                  : s.transport?.mode === 'ssh-tunnel'
                    ? `ssh://${s.transport.ssh_host}:${s.transport.remote_port ?? 3721}`
                    : (s.transport?.url ?? 'remote');
              return `${mark} ${s.id}\t${s.name}\t(${via})`;
            })
            .join('\n'),
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'use') {
        const targetId = parsed.positionals[2]?.trim();
        if (!targetId) {
          emitError(io, 'invalid_args', 'Usage: muho server use <id>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const cfg = loadServersConfigStrict(muhoHome);
        if (!cfg.servers.some((s) => s.id === targetId)) {
          emitError(
            io,
            'not_found',
            `Server profile "${targetId}" not found`,
            'Run `muho server ls` to see configured Server Profiles',
          );
          return CLI_EXIT_CODES.NOT_FOUND;
        }
        const saved = saveServersConfig(muhoHome, { ...cfg, active_server: targetId });
        emitOutput(io, jsonMode, { ok: true, active_server: saved.active_server }, () =>
          `Switched active Muho Server to "${saved.active_server}"`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm') {
        const targetId = parsed.positionals[2]?.trim();
        if (!targetId) {
          emitError(io, 'invalid_args', 'Usage: muho server rm <id>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        if (targetId === 'local') {
          emitError(io, 'forbidden', 'Built-in "local" Server Profile cannot be removed');
          return CLI_EXIT_CODES.FORBIDDEN;
        }
        const cfg = loadServersConfigStrict(muhoHome);
        const existing = cfg.servers.find((s) => s.id === targetId);
        if (!existing) {
          emitError(io, 'not_found', `Server profile "${targetId}" not found`);
          return CLI_EXIT_CODES.NOT_FOUND;
        }
        if (existing.credential_ref) {
          deleteServerCredential(muhoHome, existing.credential_ref);
        }
        const nextServers = cfg.servers.filter((s) => s.id !== targetId);
        const nextActive = cfg.active_server === targetId ? 'local' : cfg.active_server;
        const saved = saveServersConfig(muhoHome, {
          version: 1,
          active_server: nextActive,
          servers: nextServers,
        });
        emitOutput(io, jsonMode, { ok: true, removed: targetId, active_server: saved.active_server }, () =>
          `Removed Server profile "${targetId}" (active: ${saved.active_server})`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'add') {
        const id = parsed.positionals[2]?.trim();
        if (!id || id === 'local' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho server add <id> (--ssh-host <host> | --pair <muho-pair://...> | --url <url> --token <tok>) [--name <display>] [--use]',
            'ID must be alphanumeric (._-) and cannot be "local"',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const sshHost = strFlag(parsed.flags, 'ssh-host');
        const pairUri = strFlag(parsed.flags, 'pair');
        const directUrl = strFlag(parsed.flags, 'url');
        const explicitToken = strFlag(parsed.flags, 'token');
        const tlsSha256 = strFlag(parsed.flags, 'tls-sha256');
        const remotePortRaw = strFlag(parsed.flags, 'remote-port');
        const remotePort = remotePortRaw ? Number.parseInt(remotePortRaw, 10) || 3721 : 3721;
        const setUse = boolFlag(parsed.flags, 'use');
        const localIdentity = loadOrCreateServerIdentity(muhoHome);
        const clientLabel = `${hostname().replace(/\.local$/i, '') || 'muho-cli'} (CLI)`;

        let profile: ServerProfile;
        let issuedToken: string;

        if (sshHost) {
          let safeSshHost: string;
          try {
            safeSshHost = validateSshHost(sshHost);
          } catch (err) {
            emitError(io, 'invalid_args', err instanceof Error ? err.message : String(err));
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          // SSH one-shot pairing: POSIX single-quote escaped, --server local forced, auto-discovers Muho.app sidecar too
          const remoteCmd = [
            'PATH="$HOME/.muho/bin:$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH";',
            'MUHO_BIN="$(command -v muho || command -v muho-daemon || ([ -x /Applications/Muho.app/Contents/MacOS/muho-daemon ] && echo /Applications/Muho.app/Contents/MacOS/muho-daemon) || ([ -x "$HOME/Applications/Muho.app/Contents/MacOS/muho-daemon" ] && echo "$HOME/Applications/Muho.app/Contents/MacOS/muho-daemon") || true)";',
            'if [ -z "$MUHO_BIN" ]; then echo "muho executable not found on remote host (install Muho Desktop or muho CLI)" >&2; exit 127; fi;',
            '"$MUHO_BIN" server token create --server local',
            `--name ${posixSingleQuote(clientLabel)}`,
            `--client-machine-id ${posixSingleQuote(localIdentity.machine_id)}`,
            '--json',
          ].join(' ');
          const proc = Bun.spawn(
            [
              'ssh',
              '-o',
              'BatchMode=yes',
              '-o',
              'ConnectTimeout=8',
              '-o',
              'ForwardAgent=no',
              '-o',
              'ForwardX11=no',
              '-o',
              'PermitLocalCommand=no',
              '-o',
              'Tunnel=no',
              '-o',
              'StrictHostKeyChecking=accept-new',
              '--',
              safeSshHost,
              remoteCmd,
            ],
            { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
          );
          const [exitCode, stdoutText, stderrText] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
          ]);
          if (exitCode !== 0) {
            emitError(
              io,
              'daemon_unreachable',
              `SSH pairing failed on "${safeSshHost}": ${stderrText.trim() || `exit ${exitCode}`}`,
              'Ensure SSH key auth is loaded (`ssh-add`) and `muho serve` is running on the remote host',
            );
            return CLI_EXIT_CODES.DAEMON_UNREACHABLE;
          }
          let resp: { client_token?: string; identity?: ServerIdentity };
          try {
            const trimmed = stdoutText.trim();
            const jsonStart = trimmed.indexOf('{');
            resp = JSON.parse(jsonStart >= 0 ? trimmed.slice(jsonStart) : trimmed) as {
              client_token?: string;
              identity?: ServerIdentity;
            };
          } catch {
            emitError(
              io,
              'daemon_unreachable',
              `Remote host "${safeSshHost}" returned non-JSON pairing output`,
              'Check remote shell startup files for unexpected stdout output',
            );
            return CLI_EXIT_CODES.DAEMON_UNREACHABLE;
          }
          if (!resp.client_token) {
            emitError(io, 'daemon_unreachable', 'Remote host did not return a client_token');
            return CLI_EXIT_CODES.DAEMON_UNREACHABLE;
          }
          issuedToken = resp.client_token;
          profile = {
            id,
            name: strFlag(parsed.flags, 'name') || resp.identity?.display_name || safeSshHost,
            kind: 'remote',
            transport: { mode: 'ssh-tunnel', ssh_host: safeSshHost, remote_port: remotePort },
            credential_ref: `cred_${id}`,
            server_id: resp.identity?.server_id,
            machine_id: resp.identity?.machine_id,
            display_name: resp.identity?.display_name,
          };
        } else if (pairUri) {
          let payload: ReturnType<typeof parsePairingUri>;
          try {
            payload = parsePairingUri(pairUri);
          } catch (err) {
            emitError(io, 'invalid_args', err instanceof Error ? err.message : String(err));
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          const res = await fetch(`${payload.url.replace(/\/$/, '')}/api/auth/pair`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: payload.code,
              client_name: clientLabel,
              client_machine_id: localIdentity.machine_id,
            }),
          });
          const body = (await res.json().catch(() => ({}))) as {
            client_token?: string;
            identity?: ServerIdentity;
            error?: { message?: string };
          };
          if (!res.ok || !body.client_token) {
            emitError(
              io,
              'unauthorized',
              body.error?.message || `Pairing failed with HTTP ${res.status}`,
            );
            return CLI_EXIT_CODES.FORBIDDEN;
          }
          if (body.identity?.server_id && body.identity.server_id !== payload.server_id) {
            emitError(
              io,
              'forbidden',
              'Server identity mismatch during pairing (possible MITM)',
            );
            return CLI_EXIT_CODES.FORBIDDEN;
          }
          issuedToken = body.client_token;
          profile = {
            id,
            name:
              strFlag(parsed.flags, 'name') ||
              body.identity?.display_name ||
              payload.display_name ||
              id,
            kind: 'remote',
            transport: {
              mode: 'direct',
              url: payload.url.replace(/\/$/, ''),
              ...(payload.tls_sha256 ? { tls_sha256: payload.tls_sha256 } : {}),
            },
            credential_ref: `cred_${id}`,
            server_id: body.identity?.server_id ?? payload.server_id,
            machine_id: body.identity?.machine_id,
            display_name: body.identity?.display_name ?? payload.display_name,
          };
        } else if (directUrl && explicitToken) {
          let normalizedUrl: string;
          try {
            const parsedDirect = new URL(directUrl);
            if (parsedDirect.protocol !== 'http:' && parsedDirect.protocol !== 'https:') {
              throw new Error('scheme must be http or https');
            }
            normalizedUrl = parsedDirect.toString().replace(/\/$/, '');
          } catch {
            emitError(io, 'invalid_args', `Invalid --url "${directUrl}" (must be http:// or https://)`);
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          issuedToken = explicitToken;
          profile = {
            id,
            name: strFlag(parsed.flags, 'name') || id,
            kind: 'remote',
            transport: {
              mode: 'direct',
              url: normalizedUrl,
              ...(tlsSha256 ? { tls_sha256: tlsSha256 } : {}),
            },
            credential_ref: `cred_${id}`,
          };
        } else {
          emitError(
            io,
            'invalid_args',
            'Specify --ssh-host <host>, --pair <muho-pair://...>, or --url <url> --token <token>',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }

        if (tlsSha256 && profile.transport?.mode === 'direct' && !profile.transport.url.startsWith('https://')) {
          emitError(
            io,
            'invalid_args',
            'Refusing plaintext http:// URL when --tls-sha256 pinning is specified',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const cfg = loadServersConfigStrict(muhoHome);
        if (profile.credential_ref) {
          saveServerCredential(muhoHome, profile.credential_ref, issuedToken);
        }
        const nextServers = [...cfg.servers.filter((s) => s.id !== id), profile];
        const saved = saveServersConfig(muhoHome, {
          version: 1,
          active_server: setUse ? id : cfg.active_server,
          servers: nextServers,
        });
        emitOutput(io, jsonMode, { ok: true, server: profile, active_server: saved.active_server }, () =>
          `Added Muho Server "${profile.id}" (${profile.name})${setUse ? ' and switched active server' : ''}`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'install-service') {
        const portStr = strFlag(parsed.flags, 'port');
        const port = portStr !== undefined ? Number.parseInt(portStr, 10) : 3721;
        const host = strFlag(parsed.flags, 'host') ?? '127.0.0.1';
        const publicUrl = strFlag(parsed.flags, 'public-url');
        const exeLower = process.execPath.toLowerCase();
        const isCompiledSelf =
          exeLower.endsWith('/muho') ||
          exeLower.endsWith('\\muho.exe') ||
          exeLower.endsWith('/muho-daemon') ||
          exeLower.endsWith('\\muho-daemon.exe');
        const muhoBin = isCompiledSelf
          ? process.execPath
          : (Bun.which('muho') ?? (process.platform === 'win32' ? 'muho.exe' : '/usr/local/bin/muho'));
        const tpl = renderServiceTemplate({
          platform: process.platform,
          muhoBin,
          muhoHome,
          host,
          port,
          publicUrl,
        });
        const doWrite = boolFlag(parsed.flags, 'write');
        if (doWrite) {
          writeAtomicFile(tpl.defaultPath, tpl.content);
        }
        emitOutput(io, jsonMode, { ...tpl, written: doWrite }, () =>
          doWrite
            ? `Wrote ${tpl.defaultPath}\n${tpl.instructions}`
            : `# Save to ${tpl.defaultPath} (or pass --write)\n${tpl.content}\n# ${tpl.instructions}`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'info') {
        const [{ data: idRes }, { data: sys }] = await Promise.all([
          apiRequest(ctx, 'GET', '/api/ui/server/identity'),
          apiRequest(ctx, 'GET', '/api/ui/system/info'),
        ]);
        const idObj = (idRes as { identity?: ServerIdentity; headless?: boolean }).identity;
        const s = sys as { version?: string; url?: string; publicUrl?: string | null; headless?: boolean };
        emitOutput(io, jsonMode, { ...(idRes as object), system: sys, serverProfile: ctx.serverId }, () =>
          [
            `Muho Server: ${idObj?.display_name ?? 'unknown'} (${idObj?.server_id ?? '?'})`,
            `Machine ID: ${idObj?.machine_id ?? '?'}  Profile: ${ctx.serverId ?? 'local'}  Headless: ${Boolean(s.headless)}`,
            `Version: v${s.version ?? '?'}  URL: ${s.url ?? '?'}${s.publicUrl ? `  Public: ${s.publicUrl}` : ''}`,
          ].join('\n'),
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'pair') {
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/server/pair', {
          ...(strFlag(parsed.flags, 'public-url') ? { public_url: strFlag(parsed.flags, 'public-url') } : {}),
          ...(strFlag(parsed.flags, 'tls-sha256') ? { tls_sha256: strFlag(parsed.flags, 'tls-sha256') } : {}),
        });
        const p = data as { pairing_uri: string; expires_at: number };
        emitOutput(io, jsonMode, data, () =>
          [
            'One-time pairing string (expires in 5 minutes, max 3 failed attempts):',
            p.pairing_uri,
            '',
            'Run on another machine:',
            `  muho server add <name> --pair "${p.pairing_uri}" --use`,
          ].join('\n'),
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'token') {
        const action = parsed.positionals[2];
        if (action === 'ls') {
          const { data } = await apiRequest(ctx, 'GET', '/api/ui/server/tokens');
          const tokens = ((data as { tokens?: ClientTokenInfo[] }).tokens ?? []);
          emitOutput(io, jsonMode, data, () =>
            tokens.length === 0
              ? 'No client tokens issued.'
              : tokens
                  .map(
                    (t) =>
                      `${t.id}\t${t.active ? 'active' : 'revoked'}\t${t.name}\tmachine=${t.client_machine_id ?? '-'}`,
                  )
                  .join('\n'),
          );
          return CLI_EXIT_CODES.OK;
        }
        if (action === 'create') {
          const name = strFlag(parsed.flags, 'name') ?? parsed.positionals[3] ?? 'Remote Client';
          const clientMachineId = strFlag(parsed.flags, 'client-machine-id', 'machine-id');
          const { data } = await apiRequest(ctx, 'POST', '/api/ui/server/tokens', {
            name,
            ...(clientMachineId ? { client_machine_id: clientMachineId } : {}),
          });
          const res = data as { token_id: string; client_token: string };
          emitOutput(io, jsonMode, data, () =>
            `Issued client token ${res.token_id}:\n${res.client_token}`,
          );
          return CLI_EXIT_CODES.OK;
        }
        if (action === 'revoke') {
          const tokenId = parsed.positionals[3]?.trim();
          if (!tokenId) {
            emitError(io, 'invalid_args', 'Usage: muho server token revoke <token_id>');
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          const { data } = await apiRequest(ctx, 'DELETE', `/api/ui/server/tokens/${encodeURIComponent(tokenId)}`);
          emitOutput(io, jsonMode, data, () =>
            `Revoked client token "${tokenId}" and disconnected active sessions.`,
          );
          return CLI_EXIT_CODES.OK;
        }
        emitError(io, 'invalid_args', 'Usage: muho server token ls | create --name <n> | revoke <token_id>');
        return CLI_EXIT_CODES.INVALID_ARGS;
      }

      emitError(
        io,
        'invalid_args',
        'Usage: muho server ls | add | use | rm | info | pair | token | install-service',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'mission') {
      const sub = parsed.positionals[1];
      if (sub === 'archive' || sub === 'restore') {
        const mid = parsed.positionals[2] || requireMission();
        const { data } = await apiRequest(ctx, 'POST', `/api/ui/missions/${encodeURIComponent(mid)}/${sub}`);
        emitOutput(io, jsonMode, data, () =>
          sub === 'archive' ? `Archived mission "${mid}". Running terminals stay active.` : `Restored mission "${mid}"`,
        );
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'ls' && boolFlag(parsed.flags, 'archived')) {
        const { data } = await apiRequest(ctx, 'GET', '/api/ui/archived-missions');
        emitOutput(io, jsonMode, data, (d) => {
          const list = (d.missions ?? []) as Array<{
            id: string; name: string; nodeCount: number; archivedAt: number;
          }>;
          if (!list.length) return 'No archived missions found.';
          return list.map(m =>
            `${m.id}\t${m.name}\t(${m.nodeCount} nodes)\t${new Date(m.archivedAt).toISOString()}`,
          ).join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'ls') {
        const { data } = await apiRequest(ctx, 'GET', '/api/ui/missions');
        emitOutput(io, jsonMode, data, (d) => {
          const list = (d.missions ?? []) as Array<{
            mission: { id: string; name: string };
            nodes: unknown[];
          }>;
          if (list.length === 0)
            return 'No missions found. Create one with `muho mission create <id>`.';
          return list
            .map((m) => `${m.mission.id}\t${m.mission.name}\t(${m.nodes.length} nodes)`)
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      const template = MissionTemplateSchema.optional().safeParse(parsed.flags.template);
      if ((sub === 'create' || sub === 'edit') && !template.success) {
        emitError(io, 'invalid_args', 'Expected --template general|research');
        return CLI_EXIT_CODES.INVALID_ARGS;
      }

      if (sub === 'create') {
        const id = parsed.positionals[2];
        const fromFile = strFlag(parsed.flags, 'from-file');
        let body: Record<string, unknown>;
        if (fromFile && template.data) {
          emitError(io, 'invalid_args', 'Set mission.template in the YAML file when using --from-file.');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        if (fromFile) {
          body = { yaml: readFileSync(resolve(io.cwd, fromFile), 'utf8') };
        } else {
          if (!id) {
            emitError(
              io,
              'invalid_args',
              'Usage: muho mission create <id> [--name <name>] [--template general|research] [--bg <text|->]',
            );
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          const bg = await resolveTextOrStdin(strFlag(parsed.flags, 'bg'), io);
          body = {
            mission: {
              version: 1,
              mission: {
                id,
                name: strFlag(parsed.flags, 'name') ?? id,
                ...(template.data ? { template: template.data } : {}),
                background: bg,
              },
              nodes: [],
              shared: { dir: 'shared' },
            },
          };
        }
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/missions', body);
        emitOutput(io, jsonMode, data, (d) => {
          const m = d.mission as { id: string; name: string; rootPath: string };
          return `Created mission "${m.id}" (${m.name}) at ${m.rootPath}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'show') {
        const mid = parsed.positionals[2] || requireMission();
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const m = d.mission as { id: string; name: string; template?: string; background: string };
          const nodes = (d.nodes ?? []) as Array<{
            id: string;
            hc: { machine: string };
            hc_status: string | null;
          }>;
          return `Mission: ${m.id} (${m.name}) [${m.template ?? 'general'}]\nNodes (${nodes.length}): ${nodes.map((n) => `${n.id}@${n.hc.machine}[${n.hc_status ?? 'offline'}]`).join(', ')}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'edit') {
        const mid = parsed.positionals[2] || requireMission();
        const name = strFlag(parsed.flags, 'name');
        const bgFlag = strFlag(parsed.flags, 'bg');
        const background = bgFlag !== undefined ? await resolveTextOrStdin(bgFlag, io) : undefined;
        const statusVal = strFlag(parsed.flags, 'status');
        const schedEnabled = strFlag(parsed.flags, 'scheduler-enabled');
        const maxConcurrent = strFlag(parsed.flags, 'max-concurrent');
        const maxRework = strFlag(parsed.flags, 'max-rework');
        const dispatcherNode = strFlag(parsed.flags, 'dispatcher-node');
        const recAuto = strFlag(parsed.flags, 'recovery-auto-resume');
        const maxResume = strFlag(parsed.flags, 'max-resume-attempts');

        const parseStrictBool = (raw: string, flagName: string): boolean => {
          if (raw === 'true') return true;
          if (raw === 'false') return false;
          throw Object.assign(
            new Error(`Invalid value "${raw}" for --${flagName}; expected "true" or "false"`),
            { kind: 'invalid_args' },
          );
        };

        const schedulerPatch: Record<string, unknown> = {};
        if (schedEnabled !== undefined) {
          schedulerPatch.enabled = parseStrictBool(schedEnabled, 'scheduler-enabled');
        }
        if (maxConcurrent !== undefined)
          schedulerPatch.max_concurrent_nodes = Number.parseInt(maxConcurrent, 10);
        if (maxRework !== undefined)
          schedulerPatch.max_rework_rounds = Number.parseInt(maxRework, 10);
        if (dispatcherNode !== undefined) schedulerPatch.dispatcher_node = dispatcherNode;

        const recoveryPatch: Record<string, unknown> = {};
        if (recAuto !== undefined) {
          recoveryPatch.auto_resume = parseStrictBool(recAuto, 'recovery-auto-resume');
        }
        if (maxResume !== undefined) recoveryPatch.max_attempts = Number.parseInt(maxResume, 10);

        const body: Record<string, unknown> = {
          ...(name !== undefined ? { name } : {}),
          ...(template.data ? { template: template.data } : {}),
          ...(background !== undefined ? { background } : {}),
          ...(statusVal !== undefined ? { status: statusVal } : {}),
          ...(Object.keys(schedulerPatch).length > 0 ? { scheduler: schedulerPatch } : {}),
          ...(Object.keys(recoveryPatch).length > 0 ? { recovery: recoveryPatch } : {}),
          ...(boolFlag(parsed.flags, 'notify-nodes') ? { notify_nodes: true } : {}),
        };
        const { data } = await apiRequest(
          ctx,
          'PATCH',
          `/api/ui/missions/${encodeURIComponent(mid)}`,
          body,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const m = d.mission as { id: string; name: string };
          return `Updated mission "${m.id}" (${m.name})`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm') {
        const mid = parsed.positionals[2] || requireMission();
        const qs = new URLSearchParams();
        if (boolFlag(parsed.flags, 'keep-terminals')) qs.set('kill_terminals', 'false');
        if (boolFlag(parsed.flags, 'purge-files')) qs.set('purge_files', 'true');
        if (boolFlag(parsed.flags, 'no-archive-sessions')) qs.set('archive_sessions', 'false');
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/missions/${encodeURIComponent(mid)}${suffix}`,
        );
        emitOutput(io, jsonMode, data, (d) => `Deleted mission "${String(d.deleted ?? mid)}"`);
        return CLI_EXIT_CODES.OK;
      }

      emitError(io, 'invalid_args', `Unknown mission subcommand: ${sub ?? '(none)'}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'machine') {
      const sub = parsed.positionals[1];
      if (sub === 'ls') {
        const refresh = boolFlag(parsed.flags, 'refresh') ? '?refresh=true' : '';
        const { data } = await apiRequest(ctx, 'GET', `/api/ui/machines${refresh}`);
        emitOutput(io, jsonMode, data, (d) => {
          const machines = (d.machines ?? []) as Array<{
            name: string;
            is_hub: boolean;
            state: string;
            installed_harnesses: string[];
            active_node_count: number;
            skills_summary: { enabled: number; synced: number; pending: number; conflict: number };
          }>;
          if (machines.length === 0) return '(no machines)';
          return machines
            .map((m) => {
              const hubTag = m.is_hub ? ' [hub]' : '';
              const harnesses =
                m.installed_harnesses.length > 0 ? m.installed_harnesses.join(',') : '-';
              const sk = m.skills_summary;
              return `${m.name}${hubTag}\t${m.state}\tnodes=${m.active_node_count}\tharnesses=${harnesses}\tskills=${sk.synced}/${sk.enabled}${sk.conflict > 0 ? ` (${sk.conflict} conflict)` : ''}`;
            })
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'add') {
        const target = parsed.positionals[2];
        const via = strFlag(parsed.flags, 'via');
        const name = strFlag(parsed.flags, 'name');
        const session = strFlag(parsed.flags, 'session');
        const temporary = boolFlag(parsed.flags, 'temp') || boolFlag(parsed.flags, 'temporary');
        const install = boolFlag(parsed.flags, 'install');
        const syncSkills = !boolFlag(parsed.flags, 'no-sync');
        if (!target && !via) {
          emitError(
            io,
            'invalid_args',
            'Missing SSH target or --via command',
            'Usage: muho machine add <target> [--name <name>] [--install] or --via <cmd> --name <name>',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/machines', {
          ...(target ? { target } : {}),
          ...(via ? { via } : {}),
          ...(name ? { name } : {}),
          ...(session ? { session } : {}),
          ...(temporary ? { temporary: true } : {}),
          ...(install ? { install: true } : {}),
          sync_skills: syncSkills,
        });
        emitOutput(io, jsonMode, data, (d) => {
          const machine = d.machine as
            | { name?: string; state?: string; target?: string }
            | undefined;
          return `Added machine "${machine?.name ?? name ?? target}" (${machine?.state ?? 'connected'})${d.synced_skills ? ' and synced global skills' : ''}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'connect') {
        const name = parsed.positionals[2];
        if (!name) {
          emitError(io, 'invalid_args', 'Usage: muho machine connect <machine>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/machines/${encodeURIComponent(name)}/connect`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const machine = d.machine as { name?: string; state?: string } | undefined;
          return `Machine "${machine?.name ?? name}": ${machine?.state ?? 'connected'}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rename') {
        const name = parsed.positionals[2];
        const newName = parsed.positionals[3];
        if (!name || !newName) {
          emitError(io, 'invalid_args', 'Usage: muho machine rename <machine> <new_name>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const updateRefs = !boolFlag(parsed.flags, 'no-update-refs');
        const { data } = await apiRequest(
          ctx,
          'PATCH',
          `/api/ui/machines/${encodeURIComponent(name)}`,
          { new_name: newName, update_references: updateRefs },
        );
        emitOutput(io, jsonMode, data, (d) => {
          const updatedNodes = Number(d.updated_nodes ?? 0);
          const updatedSkills = Number(d.updated_skills ?? 0);
          return `Renamed machine "${name}" -> "${newName}" (updated ${updatedNodes} node(s), ${updatedSkills} skill target(s))`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'update-hc') {
        const name = parsed.positionals[2];
        if (!name) {
          emitError(io, 'invalid_args', 'Usage: muho machine update-hc <machine>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/machines/${encodeURIComponent(name)}/update-hc`,
        );
        emitOutput(io, jsonMode, data, () => `Updated remote hc on "${name}"`);
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm') {
        const name = parsed.positionals[2];
        if (!name) {
          emitError(io, 'invalid_args', 'Usage: muho machine rm <machine> [--force]');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const force = boolFlag(parsed.flags, 'force') ? '?force=true' : '';
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/machines/${encodeURIComponent(name)}${force}`,
        );
        emitOutput(io, jsonMode, data, (d) => `Removed machine "${String(d.removed ?? name)}"`);
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'info') {
        const name = parsed.positionals[2] || 'local';
        const qs = new URLSearchParams();
        if (boolFlag(parsed.flags, 'refresh')) qs.set('refresh', 'true');
        const limit = strFlag(parsed.flags, 'limit');
        if (limit) qs.set('limit', limit);
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/machines/${encodeURIComponent(name)}/telemetry${suffix}`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const t = d.telemetry as {
            machine: string;
            online: boolean;
            error?: string | null;
            system: {
              model?: string | null;
              os_name?: string | null;
              hostname?: string | null;
              arch?: string | null;
            };
            cpu: {
              model?: string | null;
              cores_logical?: number | null;
              usage_percent?: number | null;
            };
            memory: {
              used_bytes?: number | null;
              total_bytes?: number | null;
              usage_percent?: number | null;
            };
            gpus: Array<{
              index: number;
              name: string;
              utilization_percent?: number | null;
              temperature_c?: number | null;
            }>;
            processes: Array<{
              pid: number;
              name: string;
              cpu_percent: number;
              mem_percent: number;
            }>;
          };
          if (!t?.online) {
            return `${name}: offline (${t?.error ?? 'unreachable'})`;
          }
          const fmtGb = (b: number | null | undefined) =>
            b ? `${(b / 1024 ** 3).toFixed(1)} GB` : '-';
          const lines = [
            `Machine: ${t.machine} (${t.system.hostname ?? '-'})`,
            `Model:   ${t.system.model ?? '-'}`,
            `OS:      ${t.system.os_name ?? '-'} (${t.system.arch ?? '-'})`,
            `CPU:     ${t.cpu.model ?? '-'} · ${t.cpu.cores_logical ?? '-'} cores · ${t.cpu.usage_percent ?? '-'}%`,
            `Memory:  ${fmtGb(t.memory.used_bytes)} / ${fmtGb(t.memory.total_bytes)} (${t.memory.usage_percent ?? '-'}%)`,
          ];
          if (t.gpus.length > 0) {
            lines.push(
              `GPUs:    ${t.gpus.map((g) => `[${g.index}] ${g.name}${g.utilization_percent !== null && g.utilization_percent !== undefined ? ` ${g.utilization_percent}%` : ''}${g.temperature_c !== null && g.temperature_c !== undefined ? ` ${g.temperature_c}°C` : ''}`).join(' | ')}`,
            );
          }
          if (t.processes.length > 0) {
            lines.push(
              `Top:     ${t.processes
                .slice(0, 5)
                .map((p) => `${p.name}(${p.pid}) ${p.cpu_percent}% CPU / ${p.mem_percent}% MEM`)
                .join(', ')}`,
            );
          }
          return lines.join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      emitError(
        io,
        'invalid_args',
        `Unknown machine subcommand: ${sub ?? '(none)'}`,
        'Use `muho machine ls | add | connect | rename | update-hc | rm | info`',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'skill') {
      const sub = parsed.positionals[1];
      if (sub === 'ls') {
        const refresh = boolFlag(parsed.flags, 'refresh') ? '?refresh=true' : '';
        const { data } = await apiRequest(ctx, 'GET', `/api/ui/skills${refresh}`);
        emitOutput(io, jsonMode, data, (d) => {
          const skills = (d.skills ?? []) as Array<{
            id: string;
            builtin: boolean;
            enabled: boolean;
            source: { type: string; repo_url?: string; commit?: string };
            file_count: number;
            total_bytes: number;
          }>;
          const machines = (d.machines ?? []) as Array<{
            name: string;
            state: string;
            skill_states: Array<{ skill_id: string; status: string }>;
          }>;
          if (skills.length === 0) return '(no managed skills)';
          const onlineMachines = machines.filter((m) => m.state === 'connected');
          return skills
            .map((s) => {
              const syncedCount = onlineMachines.filter(
                (m) => m.skill_states.find((st) => st.skill_id === s.id)?.status === 'synced',
              ).length;
              const srcTag = s.builtin
                ? 'builtin'
                : s.source.type === 'git'
                  ? `git:${(s.source.commit ?? '').slice(0, 7) || 'head'}`
                  : s.source.type;
              const kb = Math.max(1, Math.round(s.total_bytes / 1024));
              return `${s.id}\t${s.enabled ? 'enabled' : 'disabled'}\t${srcTag}\t${s.file_count} files (${kb} KB)\tsynced=${syncedCount}/${onlineMachines.length}`;
            })
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'add') {
        const target = parsed.positionals[2];
        if (!target) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho skill add <git-url-or-local-path> [--subpath <dir>] [--ref <branch>] [--name <id>] [--overwrite] [--no-sync]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const looksLocal =
          target.startsWith('/') ||
          target.startsWith('./') ||
          target.startsWith('../') ||
          target.startsWith('~') ||
          existsSync(resolve(io.cwd, target));
        const sync = !boolFlag(parsed.flags, 'no-sync');
        const payload: Record<string, unknown> = looksLocal
          ? {
              source_type: 'local_copy',
              source_path: target.startsWith('~') ? target : resolve(io.cwd, target),
              ...(strFlag(parsed.flags, 'name') ? { id: strFlag(parsed.flags, 'name') } : {}),
              overwrite: boolFlag(parsed.flags, 'overwrite'),
              sync,
            }
          : {
              source_type: 'git',
              repo_url: target,
              ...(strFlag(parsed.flags, 'subpath')
                ? { subpath: strFlag(parsed.flags, 'subpath') }
                : {}),
              ...(strFlag(parsed.flags, 'ref') ? { ref: strFlag(parsed.flags, 'ref') } : {}),
              ...(strFlag(parsed.flags, 'name') ? { id: strFlag(parsed.flags, 'name') } : {}),
              overwrite: boolFlag(parsed.flags, 'overwrite'),
              sync,
            };
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/skills/import', payload);
        emitOutput(io, jsonMode, data, (d) => {
          const sk = d.skill as { id: string; file_count: number; total_bytes: number };
          const kb = Math.max(1, Math.round((sk?.total_bytes ?? 0) / 1024));
          const syncMap = d.sync as Record<string, { transferred_skills?: string[] }> | null;
          const syncedMachines = syncMap ? Object.keys(syncMap).join(', ') : 'skipped';
          return `Imported skill "${sk?.id}" (${sk?.file_count ?? 0} files, ${kb} KB) · sync: ${syncedMachines}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'update') {
        const targetId = parsed.positionals[2];
        const sync = !boolFlag(parsed.flags, 'no-sync');
        if (targetId) {
          const { data } = await apiRequest(
            ctx,
            'POST',
            `/api/ui/skills/${encodeURIComponent(targetId)}/update`,
            { sync },
          );
          emitOutput(io, jsonMode, data, (d) => {
            const sk = d.skill as { id: string; source?: { commit?: string } };
            return `Updated skill "${sk.id}" (${(sk.source?.commit ?? '').slice(0, 7) || 'ok'})`;
          });
          return CLI_EXIT_CODES.OK;
        }
        const { data: lsData } = await apiRequest(ctx, 'GET', '/api/ui/skills');
        const gitSkills = (
          (lsData.skills ?? []) as Array<{ id: string; source: { type: string } }>
        ).filter((s) => s.source.type === 'git');
        const updated: unknown[] = [];
        for (const s of gitSkills) {
          const res = await apiRequest(
            ctx,
            'POST',
            `/api/ui/skills/${encodeURIComponent(s.id)}/update`,
            { sync },
          );
          updated.push(res.data.skill);
        }
        emitOutput(io, jsonMode, { ok: true, updated }, () =>
          updated.length > 0
            ? `Updated ${updated.length} Git skill(s)`
            : 'No Git-sourced skills to update',
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'sync') {
        const body: Record<string, unknown> = {
          ...(strFlag(parsed.flags, 'machine')
            ? { machine: strFlag(parsed.flags, 'machine') }
            : {}),
          ...(strFlag(parsed.flags, 'skill') ? { skill_id: strFlag(parsed.flags, 'skill') } : {}),
          force: boolFlag(parsed.flags, 'force'),
        };
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/skills/sync', body);
        emitOutput(io, jsonMode, data, (d) => {
          const results = (d.results ?? {}) as Record<
            string,
            {
              online: boolean;
              transferred_skills?: string[];
              skipped_skills?: string[];
              removed_skills?: string[];
            }
          >;
          const lines = Object.entries(results).map(([m, r]) => {
            if (!r.online) return `${m}\toffline`;
            return `${m}\ttransferred=${r.transferred_skills?.length ?? 0}\tskipped=${r.skipped_skills?.length ?? 0}\tremoved=${r.removed_skills?.length ?? 0}`;
          });
          return lines.length > 0 ? lines.join('\n') : 'No online machines to sync';
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm') {
        const targetId = parsed.positionals[2];
        if (!targetId) {
          emitError(io, 'invalid_args', 'Usage: muho skill rm <skill_id> [--no-sync]');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const qs = boolFlag(parsed.flags, 'no-sync') ? '?sync=false' : '';
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/skills/${encodeURIComponent(targetId)}${qs}`,
        );
        emitOutput(io, jsonMode, data, () => `Removed managed skill "${targetId}"`);
        return CLI_EXIT_CODES.OK;
      }

      emitError(
        io,
        'invalid_args',
        `Unknown skill subcommand: ${sub ?? '(none)'}`,
        'Use `muho skill ls|add|update|sync|rm`',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'node') {
      const sub = parsed.positionals[1];

      if (sub === 'archive') {
        const nodeId = parsed.positionals[2];
        const rawTags = Array.from(
          new Set([
            ...(strFlag(parsed.flags, 'tags') ?? '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            ...listFlag(parsed.flags, 'tag')
              .map((s) => s.trim())
              .filter(Boolean),
          ]),
        );
        const body = {
          ...(nodeId ? { target_node_id: nodeId } : {}),
          ...(strFlag(parsed.flags, 'title') ? { title: strFlag(parsed.flags, 'title') } : {}),
          ...(strFlag(parsed.flags, 'summary')
            ? { summary: strFlag(parsed.flags, 'summary') }
            : {}),
          ...(rawTags.length > 0 ? { tags: rawTags } : {}),
          ...(boolFlag(parsed.flags, 'drop-worktree') ? { drop_worktree: true } : {}),
        };
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/node/archive', body);
          emitOutput(io, jsonMode, data, (d) => {
            const a = d.archive as {
              archive_id: string;
              origin_node_id: string;
              resume_mode: string;
            };
            return `Archived session of "${a.origin_node_id}" -> ${a.archive_id} (${a.resume_mode})`;
          });
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        if (!nodeId) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho node archive <node_id> [-m <id>] [--title <t>] [--summary <s>] [--tag <t>]... [--tags a,b] [--drop-worktree]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(nodeId)}/archive`,
          body,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const a = d.archive as {
            archive_id: string;
            origin_node_id: string;
            resume_mode: string;
          };
          return `Archived session of "${a.origin_node_id}" -> ${a.archive_id} (${a.resume_mode})`;
        });
        return CLI_EXIT_CODES.OK;
      }

      const mid = requireMission();

      if (sub === 'ls') {
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}`,
        );
        emitOutput(io, jsonMode, { nodes: data.nodes }, (d) => {
          const nodes = (d.nodes ?? []) as Array<{
            id: string;
            name?: string | null;
            parent: string | null;
            hc: { machine: string; tag: string; address: string | null };
            hc_status: string | null;
            reconcile_state: string;
          }>;
          return nodes
            .map((n) => {
              const label = n.name && n.name !== n.id ? `${n.id} (${n.name})` : n.id;
              return `${label}\tparent=${n.parent ?? '-'}\t${n.hc.machine}/${n.hc.tag}\taddr=${n.hc.address ?? '-'}\tstatus=${n.hc_status ?? '-'}\treconcile=${n.reconcile_state}`;
            })
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'add') {
        const nodeId = parsed.positionals[2];
        const machine = strFlag(parsed.flags, 'machine');
        const workspace = strFlag(parsed.flags, 'workspace');
        if (!nodeId || !machine || !workspace) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho node add <node_id> --machine <m> --workspace <path>',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const clientFlag = strFlag(parsed.flags, 'client');
        const parent = strFlag(parsed.flags, 'parent') ?? null;
        const agent =
          clientFlag === 'none' || !clientFlag
            ? null
            : {
                client: clientFlag,
                session_id: null,
                role: strFlag(parsed.flags, 'role') ?? nodeId,
                config:
                  strFlag(parsed.flags, 'model') || strFlag(parsed.flags, 'effort')
                    ? {
                        model: strFlag(parsed.flags, 'model'),
                        effort: strFlag(parsed.flags, 'effort'),
                      }
                    : undefined,
              };
        const nameFlag = strFlag(parsed.flags, 'name')?.trim();
        const spawnMachinesRaw = strFlag(parsed.flags, 'spawn-machines')?.trim();
        let permissions: { spawn_machines: 'self' | 'all' | string[] } | undefined;
        if (spawnMachinesRaw) {
          if (spawnMachinesRaw === 'self' || spawnMachinesRaw === 'all') {
            permissions = { spawn_machines: spawnMachinesRaw };
          } else {
            const list = spawnMachinesRaw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            if (list.length === 0) {
              emitError(
                io,
                'invalid_args',
                '--spawn-machines expects "self", "all", or a comma-separated list of machine names',
              );
              return CLI_EXIT_CODES.INVALID_ARGS;
            }
            permissions = { spawn_machines: Array.from(new Set(list)) };
          }
        }
        const node = {
          id: nodeId,
          ...(nameFlag ? { name: nameFlag } : {}),
          description: strFlag(parsed.flags, 'desc') ?? '',
          parent,
          hc: {
            machine,
            space: strFlag(parsed.flags, 'space') ?? mid,
            tag: strFlag(parsed.flags, 'tag') ?? nodeId,
            address: null,
          },
          workspace: {
            path: workspace,
            isolation: boolFlag(parsed.flags, 'worktree') ? 'git-worktree' : 'none',
            ...(boolFlag(parsed.flags, 'inherit-workspace') && parent
              ? { inherit_from: parent }
              : {}),
          },
          agent,
          ...(permissions ? { permissions } : {}),
        };
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes`,
          { node },
        );
        emitOutput(io, jsonMode, data, () => `Added node "${nodeId}" to mission "${mid}"`);
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'adopt') {
        const planFlag = strFlag(parsed.flags, 'plan');
        const bootstrap = boolFlag(parsed.flags, 'bootstrap');
        const address = parsed.positionals[2];
        const nodeId = parsed.positionals[3] ?? strFlag(parsed.flags, 'node-id');
        const spaceFlag = strFlag(parsed.flags, 'space');
        const tagFlags = listFlag(parsed.flags, 'tag');
        const machineFlag = strFlag(parsed.flags, 'machine');
        const parentFlag = strFlag(parsed.flags, 'parent');
        const clientFlag = strFlag(parsed.flags, 'client');
        const roleFlag = strFlag(parsed.flags, 'role');
        const nodeRoleFlag = strFlag(parsed.flags, 'node-role');
        const workspaceFlag = strFlag(parsed.flags, 'workspace');
        const descFlag = strFlag(parsed.flags, 'desc');

        let payload: Record<string, unknown>;

        if (planFlag) {
          const rawText =
            planFlag === '-'
              ? await io.readStdin()
              : readFileSync(resolve(io.cwd, planFlag), 'utf8');
          let parsedPlan: unknown;
          try {
            parsedPlan = JSON.parse(rawText);
          } catch (err) {
            emitError(
              io,
              'invalid_args',
              `Failed to parse --plan JSON: ${err instanceof Error ? err.message : String(err)}`,
              'Provide a JSON array of terminal specs or { "terminals": [...] }',
            );
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          const rawList = Array.isArray(parsedPlan)
            ? parsedPlan
            : parsedPlan &&
                typeof parsedPlan === 'object' &&
                Array.isArray((parsedPlan as { terminals?: unknown }).terminals)
              ? ((parsedPlan as { terminals: unknown[] }).terminals ?? [])
              : null;
          if (!rawList || rawList.length === 0) {
            emitError(
              io,
              'invalid_args',
              '--plan must contain a non-empty JSON array or { "terminals": [...] }',
            );
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          const normalized = rawList.map((entry) => {
            const item = (entry && typeof entry === 'object' ? entry : {}) as Record<
              string,
              unknown
            >;
            return {
              address: item.address,
              ...(item.node_id !== undefined || item.nodeId !== undefined
                ? { node_id: item.node_id ?? item.nodeId }
                : {}),
              ...(item.parent !== undefined ? { parent: item.parent } : {}),
              ...(item.description !== undefined || item.desc !== undefined
                ? { description: item.description ?? item.desc }
                : {}),
              ...(item.space !== undefined ? { space: item.space } : {}),
              ...(item.tag !== undefined ? { tag: item.tag } : {}),
              ...(item.client !== undefined ? { client: item.client } : {}),
              ...(item.role !== undefined ? { role: item.role } : {}),
              ...(item.node_role !== undefined || item.nodeRole !== undefined
                ? { node_role: item.node_role ?? item.nodeRole }
                : {}),
              ...(item.workspace !== undefined ? { workspace: item.workspace } : {}),
              ...(item.bootstrap !== undefined ? { bootstrap: item.bootstrap } : {}),
            };
          });
          const planBootstrap =
            !Array.isArray(parsedPlan) &&
            parsedPlan &&
            typeof parsedPlan === 'object' &&
            Boolean((parsedPlan as { bootstrap?: boolean }).bootstrap);
          payload = {
            terminals: normalized,
            ...(bootstrap || planBootstrap ? { bootstrap: true } : {}),
          };
        } else if (address) {
          payload = {
            address,
            ...(nodeId ? { node_id: nodeId } : {}),
            ...(parentFlag ? { parent: parentFlag } : {}),
            ...(spaceFlag ? { space: spaceFlag } : {}),
            ...(tagFlags.length > 0 ? { tag: tagFlags[tagFlags.length - 1] } : {}),
            ...(descFlag ? { description: descFlag } : {}),
            ...(clientFlag ? { client: clientFlag } : {}),
            ...(roleFlag ? { role: roleFlag } : {}),
            ...(nodeRoleFlag ? { node_role: nodeRoleFlag } : {}),
            ...(workspaceFlag ? { workspace: workspaceFlag } : {}),
            ...(bootstrap ? { bootstrap: true } : {}),
          };
        } else if (spaceFlag || tagFlags.length > 0) {
          const qs = new URLSearchParams({ unmanaged_only: 'true' });
          if (machineFlag) qs.set('machine', machineFlag);
          if (spaceFlag) qs.set('space', spaceFlag);
          if (tagFlags.length === 1) qs.set('tag', tagFlags[0]);
          const { data: hcData } = await apiRequest(
            ctx,
            'GET',
            `/api/ui/hc/terminals?${qs.toString()}`,
          );
          let matched = (hcData.terminals ?? []) as Array<{
            address: string;
            herdrTag?: string | null;
            title?: string | null;
            where?: string | null;
            name?: string | null;
          }>;
          if (tagFlags.length > 1) {
            const needles = tagFlags.map((t) => t.toLowerCase());
            matched = matched.filter((t) => {
              const haystack = [t.herdrTag, t.title, t.where, t.name, t.address]
                .filter((v): v is string => typeof v === 'string' && v.length > 0)
                .join(' ')
                .toLowerCase();
              return needles.some((needle) => haystack.includes(needle));
            });
          }
          if (matched.length === 0) {
            emitError(
              io,
              'not_found',
              'No unmanaged live hc terminals matched the given --space/--tag filter',
              'Run `muho hc ls --unmanaged` to inspect available terminals',
            );
            return CLI_EXIT_CODES.NOT_FOUND;
          }
          if (nodeId && matched.length > 1) {
            emitError(
              io,
              'invalid_args',
              `--node-id "${nodeId}" cannot be applied to ${matched.length} matched terminals`,
              'Use --plan <file|-> to assign individual node IDs and topology for multiple terminals',
            );
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          payload = {
            terminals: matched.map((t) => ({
              address: t.address,
              ...(nodeId ? { node_id: nodeId } : {}),
              ...(parentFlag ? { parent: parentFlag } : {}),
              ...(descFlag ? { description: descFlag } : {}),
              ...(clientFlag ? { client: clientFlag } : {}),
              ...(roleFlag ? { role: roleFlag } : {}),
              ...(nodeRoleFlag ? { node_role: nodeRoleFlag } : {}),
              ...(workspaceFlag ? { workspace: workspaceFlag } : {}),
            })),
            ...(bootstrap ? { bootstrap: true } : {}),
          };
        } else {
          emitError(
            io,
            'invalid_args',
            'Usage: muho node adopt <hc_address> [node_id] [-m <id>] | --plan <file|-> | --space <space> [--tag <q>]...',
            'Run `muho node adopt --help` for all options',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }

        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/adopt`,
          payload,
        );
        const adoptedList = (
          Array.isArray(data.adopted) ? data.adopted : data.node ? [data.node] : []
        ) as Array<{
          id?: string;
          hcAddress?: string;
          parentId?: string | null;
          client?: string | null;
        }>;
        const bootstrapped = Array.isArray(data.bootstrapped)
          ? (data.bootstrapped as string[])
          : [];
        emitOutput(io, jsonMode, data, () => {
          if (adoptedList.length === 1) {
            const n = adoptedList[0];
            const kind = n.client ? `agent=${n.client}` : 'terminal';
            const bs = bootstrapped.length > 0 ? ' (bootstrapped)' : '';
            return `Adopted hc terminal "${n.hcAddress ?? address}" as node "${n.id ?? nodeId ?? address}" [${kind}] in mission "${mid}"${bs}`;
          }
          const lines = adoptedList.map(
            (n) =>
              `  - ${n.id ?? '?'} <- ${n.hcAddress ?? '?'} [${n.client ? `agent=${n.client}` : 'terminal'}] parent=${n.parentId ?? 'root'}`,
          );
          const bsNote =
            bootstrapped.length > 0 ? `\nBootstrapped: ${bootstrapped.join(', ')}` : '';
          return `Adopted ${adoptedList.length} hc terminal(s) into mission "${mid}":\n${lines.join('\n')}${bsNote}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'edit') {
        const nodeId = parsed.positionals[2];
        if (!nodeId) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho node edit <node_id> [-m <id>] [--name <text|none>] [--parent <pid|none>] [--role <r>] [--desc <d>] [--space <s>] [--tag <t>]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const patch: Record<string, unknown> = {};
        const nameVal = strFlag(parsed.flags, 'name');
        if (nameVal !== undefined) {
          patch.name = nameVal === 'none' || nameVal.trim() === '' ? null : nameVal.trim();
        }
        const parentVal = strFlag(parsed.flags, 'parent');
        if (parentVal !== undefined) {
          patch.parent = parentVal === 'none' || parentVal === '' ? null : parentVal;
        }
        const descVal = strFlag(parsed.flags, 'desc');
        if (descVal !== undefined) patch.description = descVal;
        const spaceVal = strFlag(parsed.flags, 'space');
        const tagVal = strFlag(parsed.flags, 'tag');
        const machineVal = strFlag(parsed.flags, 'machine');
        if (spaceVal !== undefined || tagVal !== undefined || machineVal !== undefined) {
          patch.hc = {
            ...(machineVal !== undefined ? { machine: machineVal } : {}),
            ...(spaceVal !== undefined ? { space: spaceVal } : {}),
            ...(tagVal !== undefined ? { tag: tagVal } : {}),
          };
        }
        const wsVal = strFlag(parsed.flags, 'workspace');
        if (wsVal !== undefined) patch.workspace = { path: wsVal };
        const roleVal = strFlag(parsed.flags, 'role');
        const clientVal = strFlag(parsed.flags, 'client');
        if (roleVal !== undefined || clientVal !== undefined) {
          patch.agent = {
            ...(clientVal !== undefined ? { client: clientVal } : {}),
            ...(roleVal !== undefined ? { role: roleVal } : {}),
          };
        }
        if (boolFlag(parsed.flags, 'restart')) patch.restart = true;
        const { data } = await apiRequest(
          ctx,
          'PATCH',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(nodeId)}`,
          patch,
        );
        emitOutput(io, jsonMode, data, () => `Updated node "${nodeId}" in mission "${mid}"`);
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm') {
        const nodeId = parsed.positionals[2];
        if (!nodeId) {
          emitError(io, 'invalid_args', 'Usage: muho node rm <node_id> [--kill-terminal]');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const kill = boolFlag(parsed.flags, 'kill-terminal') ? 'true' : 'false';
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(nodeId)}?kill_terminal=${kill}`,
        );
        emitOutput(io, jsonMode, data, () => `Removed node "${nodeId}" from mission "${mid}"`);
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'resume') {
        const nodeId = parsed.positionals[2];
        if (!nodeId) {
          emitError(io, 'invalid_args', 'Usage: muho node resume <node_id>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(nodeId)}/resume`,
          {},
        );
        emitOutput(
          io,
          jsonMode,
          data,
          (d) => `Resumed node "${nodeId}" at hc address ${String(d.address)}`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'attach') {
        const nodeId = parsed.positionals[2];
        if (!nodeId) {
          emitError(io, 'invalid_args', 'Usage: muho node attach <node_id> [--observe]');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}`,
        );
        const nodes = (data.nodes ?? []) as Array<{ id: string; hc: { address: string | null } }>;
        const target = nodes.find((n) => n.id === nodeId);
        if (!target?.hc.address) {
          emitError(io, 'not_found', `Node "${nodeId}" has no live hc terminal address`);
          return CLI_EXIT_CODES.NOT_FOUND;
        }
        const hcArgs = ['attach', target.hc.address];
        if (boolFlag(parsed.flags, 'observe')) hcArgs.push('--observe');
        const proc = Bun.spawn(['hc', ...hcArgs], {
          stdin: 'inherit',
          stdout: 'inherit',
          stderr: 'inherit',
        });
        return await proc.exited;
      }

      emitError(io, 'invalid_args', `Unknown node subcommand: ${sub ?? '(none)'}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'reconcile') {
      const mid = requireMission();
      const apply = boolFlag(parsed.flags, 'apply');
      const dryRun = boolFlag(parsed.flags, 'dry-run') || !apply;
      const respawnStopped = boolFlag(parsed.flags, 'respawn-stopped');
      const { data } = await apiRequest(
        ctx,
        'POST',
        `/api/ui/missions/${encodeURIComponent(mid)}/reconcile?dry_run=${dryRun}&respawn_stopped=${respawnStopped}`,
        {},
      );
      emitOutput(io, jsonMode, data, (d) => {
        const entries = (d.after ?? []) as Array<{
          nodeId: string;
          state: string;
          action: string;
          detail: string;
        }>;
        const header = dryRun ? '[DRY RUN] Reconcile preview:' : 'Reconcile applied:';
        return `${header}\n${entries.map((e) => `  ${e.nodeId}: ${e.state} (${e.action}) — ${e.detail}`).join('\n')}`;
      });
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'sync') {
      const mid = requireMission();
      const { data } = await apiRequest(
        ctx,
        'POST',
        `/api/ui/missions/${encodeURIComponent(mid)}/sync`,
        { pushCli: boolFlag(parsed.flags, 'push-cli') },
      );
      emitOutput(io, jsonMode, data, () => `Synced assets for mission "${mid}"`);
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'status') {
      const mid = requireMission();
      const { data } = await apiRequest(ctx, 'GET', `/api/ui/missions/${encodeURIComponent(mid)}`);
      emitOutput(io, jsonMode, data, (d) => {
        const m = d.mission as { id: string; name: string };
        const nodes = (d.nodes ?? []) as Array<{
          id: string;
          hc: { machine: string; tag: string };
          hc_status: string | null;
          reconcile_state: string;
          queued_messages: number;
        }>;
        const openInbox = ((d.inbox ?? []) as Array<{ status: string }>).filter(
          (i) => i.status === 'open',
        ).length;
        return [
          `Mission ${m.id} (${m.name}) | Open Inbox: ${openInbox}`,
          ...nodes.map(
            (n) =>
              `  - ${n.id} [${n.hc.machine}/${n.hc.tag}] status=${n.hc_status ?? 'offline'} reconcile=${n.reconcile_state} queued=${n.queued_messages}`,
          ),
        ].join('\n');
      });
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'inbox') {
      const sub = parsed.positionals[1];
      if (sub === 'ls') {
        const all = boolFlag(parsed.flags, 'all') ? 'true' : 'false';
        const allMissions = boolFlag(parsed.flags, 'all-missions');
        if (allMissions) {
          const { data } = await apiRequest(ctx, 'GET', `/api/ui/attention?all=${all}`);
          emitOutput(io, jsonMode, data, (d) => {
            const items = (d.items ?? []) as Array<{
              id: string;
              missionId: string;
              status: string;
              autoResolved?: boolean;
              nodeId: string | null;
              title: string;
            }>;
            if (items.length === 0) return 'Live Attention is empty.';
            return items
              .map(
                (it) =>
                  `${it.id}\t[${it.autoResolved ? 'auto-resolved' : it.status}]\t${it.missionId}/${it.nodeId ?? 'mission'}\t${it.title}`,
              )
              .join('\n');
          });
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}/inbox?all=${all}`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const items = (d.items ?? []) as Array<{
            id: string;
            status: string;
            autoResolved?: boolean;
            nodeId: string | null;
            title: string;
          }>;
          if (items.length === 0) return 'Priority Inbox is empty.';
          return items
            .map(
              (it) =>
                `${it.id}\t[${it.autoResolved ? 'auto-resolved' : it.status}]\t${it.nodeId ?? 'mission'}\t${it.title}`,
            )
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'resolve') {
        const mid = requireMission();
        const itemId = parsed.positionals[2];
        const replyArg = parsed.positionals[3];
        if (!itemId || !replyArg) {
          emitError(io, 'invalid_args', 'Usage: muho inbox resolve <item_id> <reply | ->');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const reply = await resolveTextOrStdin(replyArg, io);
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/inbox/${encodeURIComponent(itemId)}/resolve`,
          { reply },
        );
        emitOutput(io, jsonMode, data, () => `Resolved inbox item "${itemId}"`);
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', `Unknown inbox subcommand: ${sub ?? '(none)'}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'message') {
      const sub = parsed.positionals[1];
      if (sub === 'cancel') {
        const messageId = parsed.positionals[2];
        if (!messageId) {
          emitError(io, 'invalid_args', 'Usage: muho message cancel <message_id> [-m <id>]');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const optionalMission = ctx.missionId ?? undefined;
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/messages/${encodeURIComponent(messageId)}/cancel`,
          optionalMission ? { mission_id: optionalMission } : {},
        );
        emitOutput(io, jsonMode, data, () => `Cancelled queued message "${messageId}"`);
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', `Unknown message subcommand: ${sub ?? '(none)'}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'superagent') {
      const sub = parsed.positionals[1] ?? 'status';
      if (sub === 'task') {
        const action = parsed.positionals[2] ?? 'list';
        const arg = parsed.positionals[3];
        const path = '/api/ui/superagent/tasks';
        if (
          action !== 'list' &&
          (!arg || !['route', 'verify', 'context', 'progress', 'cancel'].includes(action))
        ) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho superagent task list | route|context|verify|progress|cancel <JSON|->',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } =
          action === 'list'
            ? await apiRequest(ctx, 'GET', path)
            : await apiRequest(
                ctx,
                'POST',
                path + '/' + action,
                JSON.parse(await resolveTextOrStdin(arg!, io)),
              );
        emitOutput(io, jsonMode, data, (d) => JSON.stringify(d, null, 2));
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'status') {
        const { data } = await apiRequest(ctx, 'GET', '/api/ui/superagent/state');
        emitOutput(io, jsonMode, data, (d) => {
          const st = (d.state ?? {}) as {
            client?: string;
            model?: string | null;
            hc_status?: string;
            session_id?: string | null;
            epoch_turns?: number;
            active_tracks?: number;
          };
          const att = typeof d.attentionCount === 'number' ? d.attentionCount : 0;
          return `SuperAgent [${st.hc_status ?? 'stopped'}] client=${st.client ?? 'codex'}${st.model ? `/${st.model}` : ''} session=${st.session_id ?? 'none'} epoch_turns=${st.epoch_turns ?? 0} active_tracks=${st.active_tracks ?? 0} live_attention=${att}`;
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'send') {
        const msgArg = parsed.positionals[2];
        if (!msgArg) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho superagent send <message | -> [--focus-mission <id>] [--focus-node <nid>] [--reply-to <entry_id>] [--idempotency-key <key>]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const text = await resolveTextOrStdin(msgArg, io);
        const focusMission = strFlag(parsed.flags, 'focus-mission') ?? ctx.missionId ?? null;
        const focusNode = strFlag(parsed.flags, 'focus-node') ?? null;
        const replyTo = strFlag(parsed.flags, 'reply-to') ?? null;
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/superagent/messages', {
          text,
          focus_mission_id: focusMission,
          focus_node_id: focusNode,
          reply_to_id: replyTo,
          idempotency_key: strFlag(parsed.flags, 'idempotency-key'),
        }, { 'X-Muho-Actor': 'operator:cli' });
        emitOutput(io, jsonMode, data, (d) => {
          const entry = (d.entry ?? {}) as { id?: string };
          return `SuperAgent message ${entry.id ?? ''} (${String(d.prompt_status ?? d.delivery ?? 'queued')})`;
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'history') {
        const params = new URLSearchParams();
        const search = strFlag(parsed.flags, 'search');
        const around = strFlag(parsed.flags, 'around');
        const recent = strFlag(parsed.flags, 'recent');
        if (search) params.set('search', search);
        if (around) params.set('around', around);
        if (recent) params.set('recent', recent);
        const qs = params.toString();
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/superagent/history${qs ? `?${qs}` : ''}`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const entries = (d.entries ?? []) as Array<{
            id: string;
            role: string;
            kind: string;
            content: string;
          }>;
          if (entries.length === 0) return 'No matching SuperAgent history entries.';
          return entries
            .map(
              (e) =>
                `${e.id}\t[${e.role}/${e.kind}]\t${e.content.replace(/\s+/g, ' ').slice(0, 140)}`,
            )
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'rotate') {
        const summaryFlag = strFlag(parsed.flags, 'summary');
        const summary = summaryFlag ? await resolveTextOrStdin(summaryFlag, io) : undefined;
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/superagent/rotate', {
          ...(summary ? { summary } : {}),
        });
        emitOutput(
          io,
          jsonMode,
          data,
          (d) => summary?.trim()
            ? `Rotated SuperAgent session (note saved to ${String(d.memoryPath ?? 'MEMORY.md')})`
            : 'Rotated SuperAgent session. Conversation history is preserved.',
        );
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', `Unknown superagent subcommand: ${sub}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    // ======================== GROUP B (Operator & Node) ========================
    if (cmd === 'context') {
      if ('delivery' in parsed.flags) {
        if (ctx.mode !== 'node') {
          emitError(io, 'forbidden', 'Only the receiving node can read a delivery');
          return CLI_EXIT_CODES.FORBIDDEN;
        }
        const delivery = strFlag(parsed.flags, 'delivery');
        if (!delivery || !/^M-[a-z0-9-]+$/.test(delivery)) {
          emitError(io, 'invalid_args', 'Expected --delivery <message_id>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/context', { delivery });
        const body = (data.delivery as { body?: string } | undefined)?.body;
        if (typeof body !== 'string') {
          emitError(io, 'not_found', 'Delivery unavailable');
          return CLI_EXIT_CODES.NOT_FOUND;
        }
        emitOutput(io, jsonMode, data, () => body);
        return CLI_EXIT_CODES.OK;
      }
      if (ctx.mode === 'node') {
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/context', {});
        emitOutput(io, jsonMode, data, (d) => {
          const m = d.mission as { id: string; name: string };
          const s = d.self as { id: string; parent: string | null } | null;
          return [
            `Mission: ${m.id} (${m.name}) | Self: ${s?.id ?? 'unknown'} (parent=${s?.parent ?? 'none'})`,
            typeof d.personal_memory === 'string' ? d.personal_memory : '',
            typeof d.mission_notes === 'string' ? 'shared/MEMORY.md\n' + d.mission_notes : '',
          ].filter(Boolean).join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      const mid = requireMission();
      const { data } = await apiRequest(ctx, 'GET', `/api/ui/missions/${encodeURIComponent(mid)}`);
      emitOutput(io, jsonMode, data, (d) => {
        const m = d.mission as { id: string; name: string };
        return `Mission: ${m.id} (${m.name}) [Operator mode]`;
      });
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'send') {
      const key = strFlag(parsed.flags, 'idempotency-key');
      if (key && !ctx.isSuperAgent) {
        emitError(io, 'forbidden', 'Only the SuperAgent Router may specify send action keys');
        return CLI_EXIT_CODES.FORBIDDEN;
      }
      const toNode = parsed.positionals[1];
      const msgArg = parsed.positionals[2];
      if (!toNode || !msgArg) {
        emitError(
          io,
          'invalid_args',
          'Usage: muho send <to_node> <message | -> [--urgent] [--expects-reply]',
        );
        return CLI_EXIT_CODES.INVALID_ARGS;
      }
      const content = await resolveTextOrStdin(msgArg, io);
      const urgent = boolFlag(parsed.flags, 'urgent');
      const expectsReply = boolFlag(parsed.flags, 'expects-reply');
      const kind = strFlag(parsed.flags, 'kind');

      if (ctx.mode === 'node') {
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/send', {
          to: toNode,
          content,
          urgent,
          expects_reply: expectsReply,
          ...(kind ? { kind } : {}),
        });
        emitOutput(
          io,
          jsonMode,
          data,
          (d) => `Message ${String(d.message_id)} ${String(d.status)} -> ${toNode}`,
        );
        return CLI_EXIT_CODES.OK;
      }

      const mid = requireMission();
      const { data } = await apiRequest(
        ctx,
        'POST',
        `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(toNode)}/send`,
        {
          from: ctx.isSuperAgent ? 'operator:superagent' : 'operator:cli',
          origin_entry_ids: ctx.originEntryIds,
          idempotency_key: key,
          content,
          urgent,
          expects_reply: expectsReply,
          ...(kind ? { kind } : {}),
        },
      );
      emitOutput(
        io,
        jsonMode,
        data,
        (d) => `Message ${String(d.message_id)} ${String(d.status)} -> ${toNode}`,
      );
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'ask-human') {
      const title = strFlag(parsed.flags, 'title');
      const question = strFlag(parsed.flags, 'question');
      if (!title || !question) {
        emitError(
          io,
          'invalid_args',
          'Usage: muho ask-human --title <title> --question <question> [--option <opt>]...',
        );
        return CLI_EXIT_CODES.INVALID_ARGS;
      }
      const payload = {
        title,
        summary: strFlag(parsed.flags, 'summary') ?? '',
        question,
        options: listFlag(parsed.flags, 'option'),
      };
      if (ctx.mode === 'node') {
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/ask-human', payload);
        emitOutput(io, jsonMode, data, (d) => {
          const item = d.item as { id: string; title: string };
          return `Escalated to Priority Inbox: ${item.id} (${item.title})`;
        });
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', 'ask-human is intended for managed Agent nodes');
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'delegate') {
      const nodeId = parsed.positionals[1];
      const machine = strFlag(parsed.flags, 'machine');
      const workspace = strFlag(parsed.flags, 'workspace');
      const role = strFlag(parsed.flags, 'role');
      const taskArg = strFlag(parsed.flags, 'task');
      if (!nodeId || !machine || !workspace || !role) {
        emitError(
          io,
          'invalid_args',
          'Usage: muho delegate <node_id> --machine <m> --workspace <path> --role <role> --task <prompt|->',
        );
        return CLI_EXIT_CODES.INVALID_ARGS;
      }
      const task = taskArg ? await resolveTextOrStdin(taskArg, io) : undefined;
      if (ctx.mode === 'node') {
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/delegate', {
          node_id: nodeId,
          machine,
          workspace,
          role,
          task,
          card_id: strFlag(parsed.flags, 'card'),
          revision: strFlag(parsed.flags, 'revision'),
          client: strFlag(parsed.flags, 'client'),
          tag: strFlag(parsed.flags, 'tag'),
          space: strFlag(parsed.flags, 'space'),
          worktree: boolFlag(parsed.flags, 'worktree'),
          model: strFlag(parsed.flags, 'model'),
          effort: strFlag(parsed.flags, 'effort'),
          node_role: strFlag(parsed.flags, 'node-role'),
          lifecycle: strFlag(parsed.flags, 'lifecycle'),
        });
        emitOutput(io, jsonMode, data, () => `Delegated child node "${nodeId}" on ${machine}`);
        return CLI_EXIT_CODES.OK;
      }
      emitError(
        io,
        'invalid_args',
        'In Operator mode use `muho node add` + `muho reconcile --apply`',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'spawn-terminal') {
      const nodeId = parsed.positionals[1];
      if (!nodeId) {
        emitError(
          io,
          'invalid_args',
          'Usage: muho spawn-terminal <node_id> [--machine <m>] [--workspace <p>|--inherit-workspace] [--cmd <cmd>] [--replace]',
        );
        return CLI_EXIT_CODES.INVALID_ARGS;
      }
      if (ctx.mode === 'node') {
        const hasInheritFlag = parsed.flags['inherit-workspace'] === true;
        const replaceFlag = boolFlag(parsed.flags, 'replace');
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/spawn-terminal', {
          node_id: nodeId,
          machine: strFlag(parsed.flags, 'machine'),
          workspace: strFlag(parsed.flags, 'workspace'),
          ...(hasInheritFlag ? { inherit_workspace: true } : {}),
          tag: strFlag(parsed.flags, 'tag'),
          cmd: strFlag(parsed.flags, 'cmd'),
          ...(replaceFlag ? { replace: true } : {}),
        });
        emitOutput(io, jsonMode, data, () =>
          data.replaced
            ? `Replaced and restarted pure terminal node "${nodeId}"`
            : `Spawned pure terminal node "${nodeId}"`,
        );
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', 'In Operator mode use `muho node add <id> --client none`');
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === '_hook') {
      const hookKind = parsed.positionals[1];
      if (!hookKind) {
        emitError(io, 'invalid_args', 'Usage: muho _hook <session-start|pre-tool-use|stop>');
        return CLI_EXIT_CODES.INVALID_ARGS;
      }
      if (ctx.mode !== 'node') {
        return CLI_EXIT_CODES.OK;
      }
      const rawStdin = (await io.readStdin()).trim();
      let payload: Record<string, unknown> = {};
      if (rawStdin) {
        try {
          payload = JSON.parse(rawStdin) as Record<string, unknown>;
        } catch {
          payload = { raw: rawStdin };
        }
      }
      const isAgyPayload =
        typeof payload.conversationId === 'string' ||
        typeof payload.hookEventName === 'string' ||
        (payload.toolCall !== undefined && typeof payload.toolCall === 'object');
      let data: Record<string, unknown>;
      try {
        ({ data } = await apiRequest(
          ctx,
          'POST',
          `/api/agent/hook/${encodeURIComponent(hookKind)}`,
          payload,
          hookKind === 'session-start'
            ? {
                ...(effectiveEnv.MUHO_LAUNCH_ID ? { 'X-Muho-Launch-Id': effectiveEnv.MUHO_LAUNCH_ID } : {}),
                ...(effectiveEnv.MUHO_HOOK_CLIENT ? { 'X-Muho-Hook-Client': effectiveEnv.MUHO_HOOK_CLIENT } : {}),
              }
            : undefined,
        ));
      } catch (err) {
        const apiErr = err as Error & { httpStatus?: number; kind?: string };
        if (hookKind === 'pre-tool-use' && (apiErr.httpStatus === 403 || apiErr.kind === 'forbidden')) {
          io.stderr(`${apiErr.message || 'Blocked by Muho PreToolUse guard.'}\n`);
          return CLI_EXIT_CODES.FORBIDDEN;
        }
        throw err;
      }
      if (!isAgyPayload) {
        // Enforce strict Codex/Claude/Kimi hook output schemas (`additionalProperties: false`)
        // even when talking to an older un-restarted daemon that still returns `ok` / `allowed`.
        const allowedKeys =
          hookKind === 'session-start'
            ? new Set(['continue', 'hookSpecificOutput', 'stopReason', 'suppressOutput', 'systemMessage'])
            : hookKind === 'pre-tool-use'
              ? new Set([
                  'continue',
                  'decision',
                  'hookSpecificOutput',
                  'reason',
                  'stopReason',
                  'suppressOutput',
                  'systemMessage',
                ])
              : new Set(['continue', 'decision', 'reason', 'stopReason', 'suppressOutput', 'systemMessage']);
        const sanitized: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(data)) {
          if (allowedKeys.has(key)) {
            sanitized[key] = val;
          }
        }
        data = sanitized;
      }
      emitOutput(io, jsonMode, data);
      return CLI_EXIT_CODES.OK;
    }

    if (cmd === 'archive') {
      const sub = parsed.positionals[1] ?? 'ls';
      if (sub === 'ls') {
        const qs = new URLSearchParams();
        if (!boolFlag(parsed.flags, 'all') && ctx.missionId) {
          qs.set('mission', ctx.missionId);
        }
        if (strFlag(parsed.flags, 'q')) qs.set('q', strFlag(parsed.flags, 'q') as string);
        if (strFlag(parsed.flags, 'client'))
          qs.set('client', strFlag(parsed.flags, 'client') as string);
        if (strFlag(parsed.flags, 'tag')) qs.set('tag', strFlag(parsed.flags, 'tag') as string);
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const { data } = await apiRequest(ctx, 'GET', `/api/ui/archives${suffix}`);
        emitOutput(io, jsonMode, data, (d) => {
          const list = (d.archives ?? []) as Array<{
            archive_id: string;
            mission_id: string;
            client: string;
            title: string;
            machine: string;
            resume_mode: string;
          }>;
          if (list.length === 0) return 'No archived sessions found.';
          return list
            .map(
              (a) =>
                `${a.archive_id}\t${a.mission_id}\t${a.client}@${a.machine}\t[${a.resume_mode}]\t${a.title}`,
            )
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'show') {
        const archiveId = parsed.positionals[2];
        if (!archiveId) {
          emitError(io, 'invalid_args', 'Usage: muho archive show <archive_id> [--tail 20]');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const tail = strFlag(parsed.flags, 'tail') ?? '20';
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/archives/${encodeURIComponent(archiveId)}?tail=${encodeURIComponent(tail)}`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const a = d.archive as {
            archive_id: string;
            title: string;
            client: string;
            machine: string;
          };
          const turns = (d.turns ?? []) as Array<{ role: string; text: string }>;
          return `Archive ${a.archive_id}: ${a.title} (${a.client}@${a.machine})\nTurns (${turns.length}):\n${turns.map((t) => `[${t.role}] ${t.text}`).join('\n')}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'restore') {
        const archiveId = parsed.positionals[2];
        if (!archiveId) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho archive restore <archive_id> [--mission <id>] [--node-id <id>] [--parent <pid>] [--machine <m>] [--workspace <p>] [--client <c>] [--fallback-bootstrap]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const body: Record<string, unknown> = {
          ...(strFlag(parsed.flags, 'm', 'mission')
            ? { mission_id: strFlag(parsed.flags, 'm', 'mission') }
            : {}),
          ...(strFlag(parsed.flags, 'node-id')
            ? { node_id: strFlag(parsed.flags, 'node-id') }
            : {}),
          ...(strFlag(parsed.flags, 'parent') ? { parent: strFlag(parsed.flags, 'parent') } : {}),
          ...(strFlag(parsed.flags, 'tag') ? { tag: strFlag(parsed.flags, 'tag') } : {}),
          ...(strFlag(parsed.flags, 'space') ? { space: strFlag(parsed.flags, 'space') } : {}),
          ...(strFlag(parsed.flags, 'machine')
            ? { machine: strFlag(parsed.flags, 'machine') }
            : {}),
          ...(strFlag(parsed.flags, 'workspace')
            ? { workspace_path: strFlag(parsed.flags, 'workspace') }
            : {}),
          ...(strFlag(parsed.flags, 'client') ? { client: strFlag(parsed.flags, 'client') } : {}),
          ...(strFlag(parsed.flags, 'model') ? { model: strFlag(parsed.flags, 'model') } : {}),
          ...(strFlag(parsed.flags, 'effort') ? { effort: strFlag(parsed.flags, 'effort') } : {}),
          ...(boolFlag(parsed.flags, 'fallback-bootstrap') ? { fallback_bootstrap: true } : {}),
        };
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/archives/${encodeURIComponent(archiveId)}/restore`,
          body,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const n = d.node as { id: string; missionId: string };
          return `Restored archive ${archiveId} as node "${n.id}" in mission "${n.missionId}" (mode=${String(d.restoreMode)})`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm') {
        const archiveId = parsed.positionals[2];
        if (!archiveId) {
          emitError(io, 'invalid_args', 'Usage: muho archive rm <archive_id>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/archives/${encodeURIComponent(archiveId)}`,
        );
        emitOutput(io, jsonMode, data, () => `Deleted archive "${archiveId}"`);
        return CLI_EXIT_CODES.OK;
      }

      emitError(io, 'invalid_args', `Unknown archive subcommand: ${sub}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'models') {
      const sub = parsed.positionals[1] ?? 'ls';
      if (sub === 'ls') {
        const endpoint = ctx.mode === 'node' ? '/api/agent/models' : '/api/ui/models';
        const { data } = await apiRequest(ctx, 'GET', endpoint);
        emitOutput(io, jsonMode, data, (d) => {
          const list = (d.models ?? []) as Array<{
            id: string;
            client: string;
            model_name: string;
            effort?: string;
            description: string;
          }>;
          if (list.length === 0) return 'No model profiles configured.';
          return list
            .map(
              (m) =>
                `${m.id}\t${m.client}/${m.model_name}${m.effort ? ` [${m.effort}]` : ''}\t${m.description}`,
            )
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (ctx.mode === 'node') {
        emitError(io, 'forbidden', 'Only Operator mode can mutate global models catalog');
        return CLI_EXIT_CODES.FORBIDDEN;
      }
      if (sub === 'add') {
        const id = parsed.positionals[2];
        const client = strFlag(parsed.flags, 'client');
        const modelName = strFlag(parsed.flags, 'model');
        if (!id || !client || !modelName) {
          emitError(
            io,
            'invalid_args',
            `Usage: muho models add <id> --client ${HARNESS_CLI_ENUM_TEXT} --model <name> [--effort low|medium|high] [--desc <text>]`,
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/models', {
          id,
          client,
          model_name: modelName,
          ...(strFlag(parsed.flags, 'effort') ? { effort: strFlag(parsed.flags, 'effort') } : {}),
          description: strFlag(parsed.flags, 'desc') ?? '',
        });
        emitOutput(
          io,
          jsonMode,
          data,
          () => `Saved model profile "${id}" (${client}/${modelName})`,
        );
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'rm') {
        const id = parsed.positionals[2];
        if (!id) {
          emitError(io, 'invalid_args', 'Usage: muho models rm <id>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/models/${encodeURIComponent(id)}`,
        );
        emitOutput(io, jsonMode, data, () => `Removed model profile "${id}"`);
        return CLI_EXIT_CODES.OK;
      }
      emitError(io, 'invalid_args', `Unknown models subcommand: ${sub}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'glossary') {
      const sub = parsed.positionals[1] ?? 'ls';
      const formatGlossaryList = (d: Record<string, unknown>) => {
        const list = (d.items ?? []) as Array<{
          id: string;
          term: string;
          mission_id: string | null;
          status: string;
          summary: string;
          context_meaning: string;
          example: string;
          tags: string[];
        }>;
        if (list.length === 0) return 'No glossary entries found.';
        return list
          .map((item) => {
            const scopeTag = item.mission_id ? `mission:${item.mission_id}` : 'global';
            const tags = item.tags?.length ? ` [${item.tags.join(', ')}]` : '';
            const body = [
              item.summary ? `  直觉: ${item.summary}` : '',
              item.context_meaning ? `  语境: ${item.context_meaning}` : '',
              item.example ? `  示例: ${item.example}` : '',
            ]
              .filter(Boolean)
              .join('\n');
            return `• ${item.term} (${scopeTag}, ${item.status}, ${item.id})${tags}${body ? `\n${body}` : ''}`;
          })
          .join('\n\n');
      };

      if (sub === 'search' || sub === 'ls') {
        const query =
          sub === 'search'
            ? parsed.positionals.slice(2).join(' ').trim()
            : (strFlag(parsed.flags, 'q') ?? '');
        const missionOnly = boolFlag(parsed.flags, 'mission-only');
        const limitStr = strFlag(parsed.flags, 'limit');
        const limit = limitStr ? Number.parseInt(limitStr, 10) : undefined;
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/glossary/search', {
            ...(query ? { query } : {}),
            include_global: !missionOnly,
            ...(limit && Number.isFinite(limit) ? { limit } : {}),
          });
          emitOutput(io, jsonMode, data, formatGlossaryList);
          return CLI_EXIT_CODES.OK;
        }
        const missionId = ctx.missionId;
        const scope = missionOnly ? 'mission' : (strFlag(parsed.flags, 'scope') ?? 'all');
        const status = strFlag(parsed.flags, 'status') ?? (sub === 'search' ? 'done' : 'all');
        const qs = new URLSearchParams();
        if (missionId) qs.set('mission_id', missionId);
        if (scope) qs.set('scope', scope);
        if (status) qs.set('status', status);
        if (query) qs.set('q', query);
        const { data } = await apiRequest(ctx, 'GET', `/api/ui/glossary?${qs.toString()}`);
        emitOutput(io, jsonMode, data, formatGlossaryList);
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'get') {
        const term = parsed.positionals.slice(2).join(' ').trim();
        if (!term) {
          emitError(io, 'invalid_args', 'Usage: muho glossary get <term>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/glossary/get', { term });
          emitOutput(io, jsonMode, data, (d) => {
            const item = d.item as {
              term?: string;
              summary?: string;
              context_meaning?: string;
              example?: string;
            } | null;
            if (!item) return `Glossary term not found: ${term}`;
            return [
              `${item.term}`,
              item.summary ? `直觉: ${item.summary}` : '',
              item.context_meaning ? `语境: ${item.context_meaning}` : '',
              item.example ? `示例: ${item.example}` : '',
            ]
              .filter(Boolean)
              .join('\n');
          });
          return CLI_EXIT_CODES.OK;
        }
        const qs = new URLSearchParams({ status: 'done', q: term });
        if (ctx.missionId) qs.set('mission_id', ctx.missionId);
        const { data } = await apiRequest(ctx, 'GET', `/api/ui/glossary?${qs.toString()}`);
        const list = (data.items ?? []) as Array<{ term: string; normalized_term: string }>;
        const exact = list.find((i) => i.normalized_term === term.toLowerCase()) ?? list[0] ?? null;
        emitOutput(io, jsonMode, { item: exact }, () =>
          exact ? formatGlossaryList({ items: [exact] }) : `Glossary term not found: ${term}`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (ctx.mode === 'node') {
        emitError(io, 'forbidden', 'Node mode only supports `muho glossary search|ls|get`');
        return CLI_EXIT_CODES.FORBIDDEN;
      }

      if (sub === 'add') {
        const term = parsed.positionals[2]?.trim();
        if (!term) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho glossary add <term> [-m <id>] [--global] [--context <text>] [--note <text>] [--summary <s>]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const isGlobal = boolFlag(parsed.flags, 'global');
        const summary = strFlag(parsed.flags, 'summary');
        const meaning = strFlag(parsed.flags, 'meaning');
        const example = strFlag(parsed.flags, 'example');
        const tags = listFlag(parsed.flags, 'tag');
        const status = summary || meaning ? 'done' : 'queued';
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/glossary', {
          term,
          mission_id: isGlobal ? null : (ctx.missionId ?? null),
          context_snippet: strFlag(parsed.flags, 'context') ?? '',
          user_note: strFlag(parsed.flags, 'note') ?? '',
          status,
          ...(summary ? { summary } : {}),
          ...(meaning ? { context_meaning: meaning } : {}),
          ...(example ? { example } : {}),
          ...(tags.length > 0 ? { tags } : {}),
        });
        emitOutput(io, jsonMode, data, (d) => {
          const item = d.item as { id?: string; term?: string; status?: string } | undefined;
          return `Added glossary item "${item?.term ?? term}" (${item?.id ?? ''}, status=${item?.status ?? status})`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'explain') {
        const itemIds = listFlag(parsed.flags, 'id');
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/glossary/explain', {
          ...(itemIds.length > 0 ? { item_ids: itemIds } : {}),
          ...(ctx.missionId ? { mission_id: ctx.missionId } : {}),
          ...(strFlag(parsed.flags, 'client') ? { client: strFlag(parsed.flags, 'client') } : {}),
          ...(strFlag(parsed.flags, 'model') ? { model: strFlag(parsed.flags, 'model') } : {}),
          ...(strFlag(parsed.flags, 'effort') ? { effort: strFlag(parsed.flags, 'effort') } : {}),
        });
        emitOutput(io, jsonMode, data, (d) => {
          const explained = (d.explained ?? []) as unknown[];
          const failed = (d.failed ?? []) as unknown[];
          return `Explained ${explained.length} term(s), ${failed.length} failed (${d.client ?? ''}${d.model ? `/${d.model}` : ''}).`;
        });
        return CLI_EXIT_CODES.OK;
      }

      emitError(io, 'invalid_args', `Unknown glossary subcommand: ${sub}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'kanban') {
      const sub = parsed.positionals[1];
      if (sub === 'ls') {
        const status = strFlag(parsed.flags, 'status');
        const assignee = strFlag(parsed.flags, 'assignee');
        const fields = parseKeyValues(listFlag(parsed.flags, 'field'));
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/kanban/ls', {
            status,
            assignee,
            fields: Object.keys(fields).length > 0 ? fields : undefined,
          });
          emitOutput(io, jsonMode, data, (d) => formatKanbanList(d.cards));
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const qs = new URLSearchParams();
        if (status) qs.set('status', status);
        if (assignee) qs.set('assignee', assignee);
        for (const [k, v] of Object.entries(fields)) {
          qs.append('field', `${k}=${v}`);
        }
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}/kanban/cards${qs.toString() ? `?${qs.toString()}` : ''}`,
        );
        emitOutput(io, jsonMode, data, (d) => formatKanbanList(d.cards));
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'return' && ctx.mode === 'node') {
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/kanban/return', {
          id: parsed.positionals[2],
          claimId: strFlag(parsed.flags, 'claim'),
          reason: strFlag(parsed.flags, 'reason'),
        });
        emitOutput(io, jsonMode, data, (d) => JSON.stringify(d));
        return CLI_EXIT_CODES.OK;
      }

      if (
        sub &&
        ['review', 'dispatch', 'request', 'authorize', 'withdraw', 'release'].includes(sub)
      ) {
        const nodeAction = sub === 'review' || sub === 'dispatch';
        if (nodeAction !== (ctx.mode === 'node')) {
          emitError(io, 'forbidden', nodeAction ? 'Requires managed Node' : 'Requires Operator');
          return CLI_EXIT_CODES.FORBIDDEN;
        }
        const id = parsed.positionals[2];
        const flag = (name: string) => strFlag(parsed.flags, name);
        const revision = flag('revision');
        if (!id || !revision) {
          emitError(
            io,
            'invalid_args',
            'Specify card ID and --revision from muho kanban ls --json',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const path = nodeAction
          ? '/api/agent/kanban/' + sub
          : `/api/ui/missions/${encodeURIComponent(requireMission())}/kanban/cards/${encodeURIComponent(id)}/requirements`;
        const { data } = await apiRequest(ctx, 'POST', path, {
          ...(nodeAction ? { id } : { action: sub }),
          revision,
          request: flag('request'),
          reviewer: flag('reviewer'),
          verdict: flag('verdict'),
          evidence: flag('evidence'),
          scope: flag('scope'),
          acceptance: flag('acceptance'),
          question: flag('question'),
          to: flag('to'),
          claimId: flag('claim'),
          verification: flag('verification'),
        });
        emitOutput(io, jsonMode, data, (d) => JSON.stringify(d.requirement ?? d, null, 2));
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'upsert') {
        const usage =
          'Usage: muho kanban upsert [<card_id>] --title <text> [--status backlog|todo|running|review|done] [--priority P0|P1|P2] [--assignee <node>] [--complexity low|medium|high] [--t-machine <m>] [--t-workspace <path>] [--depends-on a,b] [--acceptance-type dispatcher_quick|review_agent|ask_human] [--acceptance-criteria <text>] [--lifecycle ephemeral|normal] [--version <n>]';
        const allowedUpsertFlags = new Set([
          'title',
          'status',
          'priority',
          'assignee',
          'complexity',
          't-machine',
          't-workspace',
          'depends-on',
          'acceptance-type',
          'acceptance-criteria',
          'lifecycle',
          'field',
          'artifact',
          'version',
          'm',
          'mission',
          'json',
          'as',
          'url',
          'token',
          'help',
          'h',
        ]);
        const unknownFlag = Object.keys(parsed.flags).find((key) => !allowedUpsertFlags.has(key));
        if (unknownFlag) {
          emitError(
            io,
            'invalid_args',
            `Unknown flag "--${unknownFlag}" for "muho kanban upsert". Run \`muho kanban upsert --help\` for valid options.`,
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const cardId = parsed.positionals[2];
        const titleFlag = strFlag(parsed.flags, 'title');
        if (!cardId && !titleFlag) {
          emitError(io, 'invalid_args', usage);
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const fields = parseKeyValues(listFlag(parsed.flags, 'field'));
        const artifacts = listFlag(parsed.flags, 'artifact');
        const versionRaw = strFlag(parsed.flags, 'version');
        const depsRaw = strFlag(parsed.flags, 'depends-on');
        const body: Record<string, unknown> = {
          ...(cardId ? { id: cardId } : {}),
          ...(titleFlag ? { title: titleFlag } : {}),
          ...(strFlag(parsed.flags, 'status') ? { status: strFlag(parsed.flags, 'status') } : {}),
          ...(strFlag(parsed.flags, 'priority')
            ? { priority: strFlag(parsed.flags, 'priority') }
            : {}),
          ...(strFlag(parsed.flags, 'assignee')
            ? { assignee_node: strFlag(parsed.flags, 'assignee') }
            : {}),
          ...(strFlag(parsed.flags, 'complexity')
            ? { complexity: strFlag(parsed.flags, 'complexity') }
            : {}),
          ...(strFlag(parsed.flags, 't-machine')
            ? { t_machine: strFlag(parsed.flags, 't-machine') }
            : {}),
          ...(strFlag(parsed.flags, 't-workspace')
            ? { t_workspace: strFlag(parsed.flags, 't-workspace') }
            : {}),
          ...(depsRaw !== undefined
            ? {
                depends_on: depsRaw
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(strFlag(parsed.flags, 'acceptance-type')
            ? { acceptance_type: strFlag(parsed.flags, 'acceptance-type') }
            : {}),
          ...(strFlag(parsed.flags, 'acceptance-criteria')
            ? { acceptance_criteria: strFlag(parsed.flags, 'acceptance-criteria') }
            : {}),
          ...(strFlag(parsed.flags, 'lifecycle')
            ? { lifecycle: strFlag(parsed.flags, 'lifecycle') }
            : {}),
          ...(Object.keys(fields).length > 0 ? { fields } : {}),
          ...(artifacts.length > 0 ? { artifacts } : {}),
          ...(versionRaw ? { version: Number.parseInt(versionRaw, 10) } : {}),
        };
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/kanban/upsert', body);
          emitOutput(io, jsonMode, data, (d) => {
            const c = d.card as { id: string; status: string; version: number };
            return `Upserted card ${c.id} [${c.status}] v${c.version}`;
          });
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/kanban/cards`,
          body,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const c = d.card as { id: string; status: string; version: number };
          return `Upserted card ${c.id} [${c.status}] v${c.version}`;
        });
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'schema') {
        const action = parsed.positionals[2];
        if (action === 'show') {
          if (ctx.mode === 'node') {
            const { data } = await apiRequest(ctx, 'POST', '/api/agent/kanban/schema', {});
            emitOutput(io, jsonMode, data);
            return CLI_EXIT_CODES.OK;
          }
          const mid = requireMission();
          const { data } = await apiRequest(
            ctx,
            'GET',
            `/api/ui/missions/${encodeURIComponent(mid)}/kanban`,
          );
          emitOutput(io, jsonMode, { schema: data.schema });
          return CLI_EXIT_CODES.OK;
        }
        if (action === 'add-field') {
          const name = parsed.positionals[3];
          const type = strFlag(parsed.flags, 'type') as 'text' | 'enum' | undefined;
          if (!name || !type) {
            emitError(
              io,
              'invalid_args',
              'Usage: muho kanban schema add-field <name> --type text|enum [--values a,b,c]',
            );
            return CLI_EXIT_CODES.INVALID_ARGS;
          }
          const valuesRaw = strFlag(parsed.flags, 'values');
          const addField = {
            name,
            type,
            ...(valuesRaw
              ? {
                  values: valuesRaw
                    .split(',')
                    .map((v) => v.trim())
                    .filter(Boolean),
                }
              : {}),
            ...(strFlag(parsed.flags, 'default')
              ? { default: strFlag(parsed.flags, 'default') }
              : {}),
          };
          if (ctx.mode === 'node') {
            const { data } = await apiRequest(ctx, 'POST', '/api/agent/kanban/schema', {
              addField,
            });
            emitOutput(io, jsonMode, data, () => `Added kanban field "${name}" (${type})`);
            return CLI_EXIT_CODES.OK;
          }
          const mid = requireMission();
          const { data } = await apiRequest(
            ctx,
            'PATCH',
            `/api/ui/missions/${encodeURIComponent(mid)}/kanban/schema`,
            { addField },
          );
          emitOutput(io, jsonMode, data, () => `Added kanban field "${name}" (${type})`);
          return CLI_EXIT_CODES.OK;
        }
      }

      emitError(io, 'invalid_args', `Unknown kanban subcommand: ${sub ?? '(none)'}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'shared') {
      const sub = parsed.positionals[1];
      if (sub === 'ls') {
        const subdir = parsed.positionals[2] ?? '';
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/shared/ls', { subdir });
          emitOutput(io, jsonMode, data, (d) => formatSharedList(d.entries));
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}/shared?subdir=${encodeURIComponent(subdir)}`,
        );
        emitOutput(io, jsonMode, data, (d) => formatSharedList(d.entries));
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'read') {
        const relPath = parsed.positionals[2];
        if (!relPath) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho shared read <rel_path> [--offset N] [--limit N]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const offset = strFlag(parsed.flags, 'offset')
          ? Number.parseInt(strFlag(parsed.flags, 'offset') as string, 10)
          : undefined;
        const limit = strFlag(parsed.flags, 'limit')
          ? Number.parseInt(strFlag(parsed.flags, 'limit') as string, 10)
          : undefined;

        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/shared/read', {
            path: relPath,
            offset,
            limit,
          });
          emitOutput(io, jsonMode, data, (d) => String(d.text ?? ''));
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const qs = new URLSearchParams({ path: relPath });
        if (offset !== undefined) qs.set('offset', String(offset));
        if (limit !== undefined) qs.set('limit', String(limit));
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}/shared/file?${qs.toString()}`,
        );
        emitOutput(io, jsonMode, data, (d) => String(d.text ?? ''));
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'write') {
        const relPath = parsed.positionals[2];
        const contentArg = parsed.positionals[3];
        if (!relPath || contentArg === undefined) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho shared write <rel_path> <content | -> [--mode ...]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const content = await resolveTextOrStdin(contentArg, io);
        const body = {
          path: relPath,
          content,
          mode: strFlag(parsed.flags, 'mode'),
          sha256: strFlag(parsed.flags, 'sha256'),
        };
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/shared/write', body);
          emitOutput(
            io,
            jsonMode,
            data,
            (d) => `Wrote shared/${String(d.path)} (${String(d.bytes)} bytes)`,
          );
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'PUT',
          `/api/ui/missions/${encodeURIComponent(mid)}/shared/file`,
          body,
        );
        emitOutput(
          io,
          jsonMode,
          data,
          (d) => `Wrote shared/${String(d.path)} (${String(d.bytes)} bytes)`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'stage') {
        const relPath = parsed.positionals[2];
        const dest = strFlag(parsed.flags, 'dest');
        if (!relPath || !dest) {
          emitError(io, 'invalid_args', 'Usage: muho shared stage <rel_path> --dest <remote_path>');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/shared/stage', {
            path: relPath,
            dest,
          });
          emitOutput(
            io,
            jsonMode,
            data,
            (d) => `Staged shared/${relPath} -> ${String(d.destPath)}`,
          );
          return CLI_EXIT_CODES.OK;
        }
      }

      emitError(io, 'invalid_args', `Unknown shared subcommand: ${sub ?? '(none)'}`);
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'hc') {
      const sub = parsed.positionals[1];
      if (sub === 'ls') {
        const qs = new URLSearchParams();
        const machine = strFlag(parsed.flags, 'machine');
        const space = strFlag(parsed.flags, 'space');
        const tag = strFlag(parsed.flags, 'tag');
        if (machine) qs.set('machine', machine);
        if (space) qs.set('space', space);
        if (tag) qs.set('tag', tag);
        if (boolFlag(parsed.flags, 'unmanaged')) qs.set('unmanaged_only', 'true');
        const q = qs.toString() ? `?${qs.toString()}` : '';
        const { data } = await apiRequest(ctx, 'GET', `/api/ui/hc/terminals${q}`);
        emitOutput(io, jsonMode, data, (d) => {
          const list = (d.terminals ?? []) as Array<{
            address: string;
            machine: string;
            herdrSpaceName: string | null;
            herdrTag: string | null;
            cwd: string;
            effectiveCwd?: string;
            detectedClient?: string | null;
            title: string | null;
            status: string | null;
            managedBy: { missionId: string; nodeId: string | null } | null;
          }>;
          if (list.length === 0) return 'No live hc terminals found.';
          return list
            .map((t) => {
              const loc = `${t.herdrSpaceName ?? '-'}/${t.herdrTag ?? '-'}`;
              const kind = t.detectedClient ? `agent=${t.detectedClient}` : 'terminal';
              const owner = t.managedBy
                ? `mission=${t.managedBy.missionId}:${t.managedBy.nodeId ?? '?'}`
                : 'unmanaged';
              const cwd = t.effectiveCwd ?? t.cwd;
              return `${t.address}\t${t.machine}\t${loc}\t${kind}\tstatus=${t.status ?? '-'}\t${owner}\tcwd=${cwd}${t.title ? `\t${t.title}` : ''}`;
            })
            .join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'check-update') {
        const force = boolFlag(parsed.flags, 'force');
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/system/hc/check${force ? '?force=true' : ''}`,
        );
        emitOutput(io, jsonMode, data, (d) => {
          const r = d as {
            currentVersion: string | null;
            latestVersion: string | null;
            updateAvailable: boolean;
            remoteMachines: Array<{ name: string; hcVersion: string | null; outdated: boolean }>;
            error: string | null;
          };
          const lines = [
            `hc-core local: ${r.currentVersion ?? 'unknown'} · latest: ${r.latestVersion ?? 'unknown'}${r.updateAvailable ? ' (update available)' : ' (up to date)'}`,
          ];
          if (r.error) lines.push(`warning: ${r.error}`);
          for (const m of r.remoteMachines ?? []) {
            lines.push(`  remote ${m.name}: ${m.hcVersion ?? 'unknown'}${m.outdated ? ' [outdated]' : ''}`);
          }
          return lines.join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'update') {
        const version = strFlag(parsed.flags, 'version');
        const syncRemotes = boolFlag(parsed.flags, 'sync-remotes');
        const force = boolFlag(parsed.flags, 'force');
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/system/hc/update', {
          ...(version ? { version } : {}),
          syncRemotes,
          force,
        });
        emitOutput(io, jsonMode, data, (d) => {
          const r = d as {
            previousVersion: string | null;
            currentVersion: string | null;
            remoteResults?: Array<{ machine: string; ok: boolean; hcVersion?: string | null; error?: string }>;
          };
          const lines = [
            `hc-core updated: ${r.previousVersion ?? '?'} -> ${r.currentVersion ?? '?'} (running terminals preserved)`,
          ];
          for (const rem of r.remoteResults ?? []) {
            lines.push(
              rem.ok
                ? `  remote ${rem.machine}: synced (${rem.hcVersion ?? 'ok'})`
                : `  remote ${rem.machine}: failed (${rem.error ?? 'unknown'})`,
            );
          }
          return lines.join('\n');
        });
        return CLI_EXIT_CODES.OK;
      }
      if (sub === 'restart') {
        const { data } = await apiRequest(ctx, 'POST', '/api/ui/system/hc/restart', {});
        emitOutput(io, jsonMode, data, (d) => {
          const r = d as { version: string | null };
          return `hc-core restarted cleanly (version ${r.version ?? 'online'}, running terminals preserved)`;
        });
        return CLI_EXIT_CODES.OK;
      }
      emitError(
        io,
        'invalid_args',
        `Unknown hc subcommand: ${sub ?? '(none)'}`,
        'Use `muho hc ls | check-update | update | restart`',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'terminal') {
      const sub = parsed.positionals[1];
      const target = parsed.positionals[2];
      if (sub === 'read' && target) {
        const lines = Number.parseInt(strFlag(parsed.flags, 'lines') ?? '80', 10) || 80;
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/terminal/read', {
            target,
            lines,
          });
          emitOutput(io, jsonMode, data, (d) => String(d.text ?? ''));
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'GET',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(target)}/terminal-read?lines=${lines}`,
        );
        emitOutput(io, jsonMode, data, (d) => String(d.text ?? ''));
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'exec' && target) {
        const cmdArg = parsed.positionals[3];
        if (!cmdArg) {
          emitError(
            io,
            'invalid_args',
            'Usage: muho terminal exec <node_id> <shell_command | -> [-m <id>]',
          );
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        const command = await resolveTextOrStdin(cmdArg, io);
        if (!command.trim()) {
          emitError(io, 'invalid_args', 'Command cannot be empty');
          return CLI_EXIT_CODES.INVALID_ARGS;
        }
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/terminal/exec', {
            target,
            command,
          });
          emitOutput(
            io,
            jsonMode,
            data,
            (d) => `Executed command in terminal "${target}" (${String(d.address ?? '')})`,
          );
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(target)}/terminal-exec`,
          {
            from: 'operator:cli',
            command,
          },
        );
        emitOutput(
          io,
          jsonMode,
          data,
          (d) => `Executed command in terminal "${target}" (${String(d.address ?? '')})`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'restart' && target) {
        const cmdFlag = strFlag(parsed.flags, 'cmd');
        const workspaceFlag = strFlag(parsed.flags, 'workspace');
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/terminal/restart', {
            target,
            ...(cmdFlag !== undefined ? { cmd: cmdFlag } : {}),
            ...(workspaceFlag !== undefined ? { workspace: workspaceFlag } : {}),
          });
          emitOutput(
            io,
            jsonMode,
            data,
            (d) => `Restarted terminal "${target}" (${String(d.address ?? '')})`,
          );
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'POST',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(target)}/resume`,
          {
            ...(cmdFlag !== undefined ? { cmd: cmdFlag } : {}),
            ...(workspaceFlag !== undefined ? { workspace: workspaceFlag } : {}),
          },
        );
        emitOutput(
          io,
          jsonMode,
          data,
          (d) => `Restarted terminal "${target}" (${String(d.address ?? '')})`,
        );
        return CLI_EXIT_CODES.OK;
      }

      if (sub === 'rm' && target) {
        const keepTerminal = boolFlag(parsed.flags, 'keep-terminal');
        if (ctx.mode === 'node') {
          const { data } = await apiRequest(ctx, 'POST', '/api/agent/terminal/rm', {
            target,
            kill_terminal: !keepTerminal,
          });
          emitOutput(io, jsonMode, data, () => `Removed terminal node "${target}"`);
          return CLI_EXIT_CODES.OK;
        }
        const mid = requireMission();
        const { data } = await apiRequest(
          ctx,
          'DELETE',
          `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(target)}?kill_terminal=${keepTerminal ? 'false' : 'true'}`,
        );
        emitOutput(io, jsonMode, data, () => `Removed terminal node "${target}"`);
        return CLI_EXIT_CODES.OK;
      }

      emitError(
        io,
        'invalid_args',
        'Usage: muho terminal read <node_id> [--lines 80] | exec <node_id> <cmd|-> | restart <node_id> [--cmd <cmd>] [--workspace <p>] | rm <node_id> [--keep-terminal]',
      );
      return CLI_EXIT_CODES.INVALID_ARGS;
    }

    if (cmd === 'session') {
      const sub = parsed.positionals[1];
      const target = parsed.positionals[2];
      if (sub !== 'read' || !target) {
        emitError(io, 'invalid_args', 'Usage: muho session read <node_or_session_id> [--tail 10]');
        return CLI_EXIT_CODES.INVALID_ARGS;
      }
      const tail = Number.parseInt(strFlag(parsed.flags, 'tail') ?? '10', 10) || 10;
      if (ctx.mode === 'node') {
        const { data } = await apiRequest(ctx, 'POST', '/api/agent/session/read', { target, tail });
        emitOutput(io, jsonMode, data, (d) => formatSessionTurns(d.turns));
        return CLI_EXIT_CODES.OK;
      }
      const mid = requireMission();
      const { data } = await apiRequest(
        ctx,
        'GET',
        `/api/ui/missions/${encodeURIComponent(mid)}/nodes/${encodeURIComponent(target)}/session?tail=${tail}`,
      );
      emitOutput(io, jsonMode, data, (d) => formatSessionTurns(d.turns));
      return CLI_EXIT_CODES.OK;
    }

    emitError(io, 'invalid_args', `Unknown command: "${cmd}"`, 'Run `muho --help`');
    return CLI_EXIT_CODES.INVALID_ARGS;
  } catch (err) {
    const e = err as Error & { kind?: string; hint?: string; httpStatus?: number };
    const code = mapErrorKindToExitCode(e.kind, e.httpStatus);
    emitError(io, e.kind ?? 'error', e.message, e.hint);
    return code;
  }
}

function formatKanbanList(cards: unknown): string {
  const list = (cards ?? []) as Array<{
    id: string;
    status: string;
    priority: string;
    assignee_node: string | null;
    title: string;
    version: number;
  }>;
  if (list.length === 0) return 'No kanban cards.';
  return list
    .map(
      (c) =>
        `${c.id}\t[${c.status}]\t${c.priority}\t@${c.assignee_node ?? '-'}\tv${c.version}\t${c.title}`,
    )
    .join('\n');
}

function formatSharedList(entries: unknown): string {
  const list = (entries ?? []) as Array<{ path: string; type: string; size: number }>;
  if (list.length === 0) return 'Shared directory is empty.';
  return list.map((e) => `${e.type === 'dir' ? 'd' : '-'} ${e.path} (${e.size}B)`).join('\n');
}

function formatSessionTurns(turns: unknown): string {
  const list = (turns ?? []) as Array<{ index: number; role: string; text: string }>;
  if (list.length === 0) return 'No mirrored session turns found.';
  return list.map((t) => `#${t.index} [${t.role}] ${t.text}`).join('\n');
}
