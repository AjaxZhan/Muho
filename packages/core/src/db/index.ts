import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { type BunSQLiteDatabase, drizzle } from 'drizzle-orm/bun-sqlite';
import * as schema from './schema.ts';

export type MuhoDb = BunSQLiteDatabase<typeof schema>;

export interface MuhoDatabaseHandle {
  sqlite: Database;
  db: MuhoDb;
  close(): void;
}

const INIT_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT 'general',
  root_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS disabled_machines (
  name TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  session TEXT,
  temporary INTEGER NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  name TEXT,
  parent_id TEXT,
  description TEXT NOT NULL DEFAULT '',
  hc_machine TEXT NOT NULL,
  hc_space TEXT NOT NULL,
  hc_tag TEXT NOT NULL,
  hc_address TEXT,
  workspace_path TEXT NOT NULL,
  effective_workspace_path TEXT,
  isolation TEXT NOT NULL DEFAULT 'none',
  inherit_from TEXT,
  client TEXT,
  config_json TEXT,
  session_id TEXT,
  rollout_path TEXT,
  reconcile_state TEXT NOT NULL DEFAULT 'missing',
  hc_status TEXT,
  last_turn INTEGER NOT NULL DEFAULT 0,
  base_tree_ref TEXT,
  last_turn_tree_ref TEXT,
  node_role TEXT NOT NULL DEFAULT 'normal',
  lifecycle TEXT NOT NULL DEFAULT 'normal',
  ownership TEXT NOT NULL DEFAULT 'managed',
  interrupt_reason TEXT,
  interrupted_at INTEGER,
  auto_resume_attempts INTEGER NOT NULL DEFAULT 0,
  completion_id TEXT,
  seen_completion_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS nodes_mission_id_idx ON nodes (mission_id, id);

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  content TEXT NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'queued',
  expects_reply INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  target_turn INTEGER,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER
);
CREATE INDEX IF NOT EXISTS messages_delivery_idx ON messages (mission_id, to_node, status);
CREATE INDEX IF NOT EXISTS messages_edge_idx ON messages (mission_id, from_node, to_node, created_at);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  parent_node TEXT NOT NULL,
  child_node TEXT NOT NULL,
  events_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subscriptions_child_idx ON subscriptions (mission_id, child_node, active);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  actor_node TEXT NOT NULL,
  target_node TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_mission_ts_idx ON events (mission_id, ts);

CREATE TABLE IF NOT EXISTS inbox_items (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  node_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT '',
  options_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  auto_resolved INTEGER NOT NULL DEFAULT 0,
  resolution_text TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS inbox_mission_status_idx ON inbox_items (mission_id, status);

CREATE TABLE IF NOT EXISTS kanban_cards (
  id TEXT NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'P1',
  assignee_node TEXT,
  complexity TEXT,
  t_machine TEXT,
  t_workspace TEXT,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  acceptance_type TEXT NOT NULL DEFAULT 'dispatcher_quick',
  acceptance_criteria TEXT,
  lifecycle TEXT NOT NULL DEFAULT 'ephemeral',
  requirement_json TEXT,
  rework_count INTEGER NOT NULL DEFAULT 0,
  fields_json TEXT NOT NULL DEFAULT '{}',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS kanban_mission_card_idx ON kanban_cards (mission_id, id);

CREATE TABLE IF NOT EXISTS session_mirrors (
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  machine TEXT NOT NULL,
  remote_path TEXT NOT NULL,
  session_id TEXT NOT NULL,
  line_offset INTEGER NOT NULL DEFAULT 1,
  last_synced_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS mirror_mission_node_idx ON session_mirrors (mission_id, node_id);

CREATE TABLE IF NOT EXISTS archived_sessions (
  archive_id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL,
  origin_mission_deleted INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  origin_node_id TEXT NOT NULL,
  kanban_card_id TEXT,
  client TEXT NOT NULL,
  session_id TEXT,
  rollout_path TEXT,
  mirror_path TEXT,
  machine TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  effective_workspace_path TEXT NOT NULL,
  isolation TEXT NOT NULL DEFAULT 'none',
  worktree_preserved INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  effort TEXT,
  resume_mode TEXT NOT NULL DEFAULT 'native',
  archived_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS archived_sessions_mission_idx ON archived_sessions (mission_id, archived_at);
CREATE INDEX IF NOT EXISTS archived_sessions_client_idx ON archived_sessions (client, archived_at);

CREATE TABLE IF NOT EXISTS operator_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  client TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  cwd TEXT NOT NULL,
  hc_space TEXT NOT NULL DEFAULT '_muho-operator',
  hc_tag TEXT NOT NULL,
  hc_address TEXT,
  hc_status TEXT NOT NULL DEFAULT 'stopped',
  session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS glossary_items (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT,
  term TEXT NOT NULL,
  normalized_term TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  context_snippet TEXT NOT NULL DEFAULT '',
  source_node_id TEXT,
  source_client TEXT,
  source_workspace TEXT,
  user_note TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  context_meaning TEXT NOT NULL DEFAULT '',
  example TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  explained_by_client TEXT,
  explained_by_model TEXT,
  error_message TEXT,
  user_edited INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  explained_at INTEGER
);
CREATE INDEX IF NOT EXISTS glossary_mission_status_idx ON glossary_items (mission_id, status, updated_at);
CREATE INDEX IF NOT EXISTS glossary_normalized_term_idx ON glossary_items (normalized_term, mission_id);

CREATE TABLE IF NOT EXISTS client_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  client_machine_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS client_tokens_active_idx ON client_tokens (revoked_at, created_at);

CREATE TABLE IF NOT EXISTS superagent_entries (
  id TEXT PRIMARY KEY NOT NULL,
  reply_to_id TEXT,
  epoch_session_id TEXT,
  role TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'chat',
  visibility TEXT NOT NULL DEFAULT 'visible',
  content TEXT NOT NULL DEFAULT '',
  focus_mission_id TEXT,
  focus_node_id TEXT,
  linked_message_id TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS superagent_entries_created_idx ON superagent_entries (created_at);
CREATE INDEX IF NOT EXISTS superagent_entries_linked_msg_idx ON superagent_entries (linked_message_id);
CREATE INDEX IF NOT EXISTS superagent_entries_epoch_idx ON superagent_entries (epoch_session_id, created_at);
CREATE INDEX IF NOT EXISTS superagent_entries_reply_idx ON superagent_entries (reply_to_id, created_at);

CREATE TABLE IF NOT EXISTS superagent_rounds (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  action_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  origin_ids TEXT NOT NULL,
  target_node TEXT NOT NULL,
  selection TEXT NOT NULL,
  message_id TEXT UNIQUE,
  phase TEXT NOT NULL,
  result TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS superagent_round_card ON superagent_rounds(mission_id, card_id, created_at);
CREATE TABLE IF NOT EXISTS superagent_pending_refs (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES superagent_entries(id) ON DELETE CASCADE,
  origin_ids TEXT NOT NULL,
  round_id TEXT
);

CREATE TABLE IF NOT EXISTS superagent_prompts (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES superagent_entries(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  origin_entry_ids TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  batch_id TEXT,
  session_id TEXT,
  target_turn INTEGER,
  covered INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(source, dedupe_key)
);
CREATE INDEX IF NOT EXISTS superagent_prompts_queue_idx ON superagent_prompts(status, created_at);
CREATE INDEX IF NOT EXISTS superagent_prompts_batch_idx ON superagent_prompts(batch_id);
CREATE INDEX IF NOT EXISTS superagent_prompts_history_idx ON superagent_prompts(source, status, created_at);

CREATE TABLE IF NOT EXISTS openviking_queue (
  entry_id TEXT PRIMARY KEY REFERENCES superagent_entries(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  mission_id TEXT REFERENCES missions(id) ON DELETE CASCADE,
  peer TEXT NOT NULL,
  due INTEGER NOT NULL,
  session TEXT,
  task TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  completed INTEGER
);
CREATE INDEX IF NOT EXISTS openviking_due ON openviking_queue(connection_id, completed, due);
CREATE INDEX IF NOT EXISTS openviking_session ON openviking_queue(session);

-- Retain openviking_queue for pre-personal-memory installations. Never replay it into Self.
CREATE TABLE IF NOT EXISTS personal_memory_queue (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  source TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  content TEXT,
  created_at INTEGER NOT NULL,
  due INTEGER NOT NULL,
  session TEXT,
  task TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  completed INTEGER
);
CREATE INDEX IF NOT EXISTS personal_memory_origin ON personal_memory_queue(source, fingerprint, created_at);
CREATE INDEX IF NOT EXISTS personal_memory_due ON personal_memory_queue(connection_id, completed, due);
CREATE INDEX IF NOT EXISTS personal_memory_session ON personal_memory_queue(session);

CREATE TABLE IF NOT EXISTS superagent_tracks (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  origin_entry_id TEXT,
  origin_entry_ids TEXT,
  session_id TEXT,
  action_key TEXT,
  request_hash TEXT,
  linked_message_id TEXT,
  baseline_turn INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'watching',
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS superagent_tracks_status_idx ON superagent_tracks (status, mission_id, node_id);

CREATE TABLE IF NOT EXISTS feishu_inbound (
  scope TEXT NOT NULL,
  message_id TEXT NOT NULL,
  source TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  entry_id TEXT UNIQUE,
  inbox_id TEXT,
  PRIMARY KEY (scope, message_id)
);
CREATE INDEX IF NOT EXISTS feishu_source_idx ON feishu_inbound(source);

CREATE TABLE IF NOT EXISTS feishu_outbox (
  uuid TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  inbox_id TEXT,
  version TEXT,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt INTEGER,
  retry_at INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,
  UNIQUE (source, dedupe_key),
  UNIQUE (source, message_id)
);
CREATE INDEX IF NOT EXISTS feishu_queue_idx ON feishu_outbox(source, status, retry_at);
CREATE INDEX IF NOT EXISTS feishu_inbox_idx ON feishu_outbox(source, inbox_id);

CREATE TABLE IF NOT EXISTS activity_hourly (
  bucket_ts INTEGER NOT NULL,
  mission_id TEXT NOT NULL,
  busy_ms INTEGER NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_ts, mission_id)
);
CREATE INDEX IF NOT EXISTS activity_hourly_bucket_idx ON activity_hourly (bucket_ts);
`;

const MIGRATION_COLUMNS: Array<{ table: string; column: string; definition: string }> = [
  { table: 'missions', column: 'archived_at', definition: 'INTEGER' },
  { table: 'missions', column: 'template', definition: "TEXT NOT NULL DEFAULT 'general'" },
  ...['origin_entry_ids', 'session_id', 'action_key', 'request_hash'].map((column) => ({
    table: 'superagent_tracks', column, definition: 'TEXT',
  })),
  { table: 'nodes', column: 'node_role', definition: "TEXT NOT NULL DEFAULT 'normal'" },
  { table: 'nodes', column: 'lifecycle', definition: "TEXT NOT NULL DEFAULT 'normal'" },
  { table: 'nodes', column: 'ownership', definition: "TEXT NOT NULL DEFAULT 'managed'" },
  { table: 'nodes', column: 'interrupt_reason', definition: 'TEXT' },
  { table: 'nodes', column: 'interrupted_at', definition: 'INTEGER' },
  { table: 'nodes', column: 'auto_resume_attempts', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'kanban_cards', column: 'requirement_json', definition: 'TEXT' },
  { table: 'kanban_cards', column: 'complexity', definition: 'TEXT' },
  { table: 'kanban_cards', column: 't_machine', definition: 'TEXT' },
  { table: 'kanban_cards', column: 't_workspace', definition: 'TEXT' },
  { table: 'kanban_cards', column: 'depends_on_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
  {
    table: 'kanban_cards',
    column: 'acceptance_type',
    definition: "TEXT NOT NULL DEFAULT 'dispatcher_quick'",
  },
  { table: 'kanban_cards', column: 'acceptance_criteria', definition: 'TEXT' },
  { table: 'kanban_cards', column: 'lifecycle', definition: "TEXT NOT NULL DEFAULT 'ephemeral'" },
  { table: 'kanban_cards', column: 'rework_count', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'nodes', column: 'name', definition: 'TEXT' },
  { table: 'inbox_items', column: 'auto_resolved', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'nodes', column: 'harness_version', definition: 'TEXT' },
  { table: 'nodes', column: 'delivery_hold', definition: 'TEXT' },
  { table: 'nodes', column: 'idle_released_at', definition: 'INTEGER' },
  { table: 'nodes', column: 'permissions_json', definition: 'TEXT' },
  { table: 'nodes', column: 'token_generation', definition: 'INTEGER NOT NULL DEFAULT 1' },
  { table: 'nodes', column: 'session_launch_id', definition: 'TEXT' },
  { table: 'nodes', column: 'memory_launch_at', definition: 'INTEGER' },
  { table: 'nodes', column: 'session_binding_state', definition: 'TEXT' },
  { table: 'nodes', column: 'binding_version', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'nodes', column: 'session_sequence', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'nodes', column: 'session_yaml_pending', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'nodes', column: 'completion_id', definition: 'TEXT' },
  { table: 'nodes', column: 'seen_completion_id', definition: 'TEXT' },
  { table: 'operator_sessions', column: 'harness_version', definition: 'TEXT' },
  { table: 'operator_sessions', column: 'pause_id', definition: 'TEXT' },
  { table: 'operator_sessions', column: 'epoch_turns', definition: 'INTEGER NOT NULL DEFAULT 0' },
];

function applyColumnMigrations(sqlite: Database): void {
  const colsByTable = new Map<string, Set<string>>();
  for (const m of MIGRATION_COLUMNS) {
    let cols = colsByTable.get(m.table);
    if (!cols) {
      const rows = sqlite.query(`PRAGMA table_info(${m.table})`).all() as Array<{ name: string }>;
      cols = new Set(rows.map((r) => r.name));
      colsByTable.set(m.table, cols);
    }
    if (!cols.has(m.column)) {
      sqlite.exec(`ALTER TABLE ${m.table} ADD COLUMN ${m.column} ${m.definition}`);
      cols.add(m.column);
    }
  }
}

function applyDataMigrations(sqlite: Database): void {
  const doneMigKey = 'done_completion_migrated_v1';
  const run = sqlite.transaction(() => {
    const flag = sqlite
      .query('SELECT value FROM schema_meta WHERE key = ?1')
      .get(doneMigKey) as { value: string } | null;
    if (flag) return;
    const rows = sqlite
      .query("SELECT mission_id, id FROM nodes WHERE hc_status = 'done' AND completion_id IS NULL")
      .all() as Array<{ mission_id: string; id: string }>;
    const updateStmt = sqlite.query(
      'UPDATE nodes SET completion_id = ?1 WHERE mission_id = ?2 AND id = ?3 AND completion_id IS NULL',
    );
    for (const row of rows) {
      const migId = `cmp_mig_${randomBytes(6).toString('hex')}`;
      updateStmt.run(migId, row.mission_id, row.id);
    }
    sqlite
      .query('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, ?2)')
      .run(doneMigKey, '1');
  });
  run();
}

/**
 * Opens or initializes `$MUHO_HOME/muho.db` in SQLite WAL mode with foreign keys enabled.
 * Accepts `':memory:'` for fast isolated unit tests.
 */
export function openMuhoDatabase(dbPath: string): MuhoDatabaseHandle {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const sqlite = new Database(dbPath, { create: true });
  sqlite.exec(INIT_SQL);
  applyColumnMigrations(sqlite);
  applyDataMigrations(sqlite);
  sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS superagent_action_idx ON superagent_tracks(action_key)');
  const db = drizzle(sqlite, { schema });
  return {
    sqlite,
    db,
    close() {
      sqlite.close();
    },
  };
}
