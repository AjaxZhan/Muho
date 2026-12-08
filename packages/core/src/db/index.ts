import { Database } from 'bun:sqlite';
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
  root_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT NOT NULL,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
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
  last_turn_tree_ref TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS nodes_mission_id_idx ON nodes (mission_id, id);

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
`;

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
  const db = drizzle(sqlite, { schema });
  return {
    sqlite,
    db,
    close() {
      sqlite.close();
    },
  };
}
