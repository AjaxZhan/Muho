import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const missions = sqliteTable('missions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  template: text('template').notNull().default('general'),
  rootPath: text('root_path').notNull(),
  status: text('status').notNull().default('active'),
  archivedAt: integer('archived_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Terminal-captured glossary basket & user-revisable Mission/Global term knowledge base. */
export const glossaryItems = sqliteTable('glossary_items', {
  id: text('id').primaryKey(),
  missionId: text('mission_id'),
  term: text('term').notNull(),
  normalizedTerm: text('normalized_term').notNull(),
  status: text('status').notNull().default('queued'),
  contextSnippet: text('context_snippet').notNull().default(''),
  sourceNodeId: text('source_node_id'),
  sourceClient: text('source_client'),
  sourceWorkspace: text('source_workspace'),
  userNote: text('user_note').notNull().default(''),
  summary: text('summary').notNull().default(''),
  contextMeaning: text('context_meaning').notNull().default(''),
  example: text('example').notNull().default(''),
  tagsJson: text('tags_json').notNull().default('[]'),
  aliasesJson: text('aliases_json').notNull().default('[]'),
  explainedByClient: text('explained_by_client'),
  explainedByModel: text('explained_by_model'),
  errorMessage: text('error_message'),
  userEdited: integer('user_edited', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  explainedAt: integer('explained_at'),
});

export const disabledMachines = sqliteTable('disabled_machines', {
  name: text('name').primaryKey(),
  target: text('target').notNull(),
  session: text('session'),
  temporary: integer('temporary', { mode: 'boolean' }).notNull(),
  confirmed: integer('confirmed', { mode: 'boolean' }).notNull().default(false),
});

export const nodes = sqliteTable(
  'nodes',
  {
    id: text('id').notNull(),
    missionId: text('mission_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'cascade' }),
    name: text('name'),
    parentId: text('parent_id'),
    description: text('description').notNull().default(''),
    hcMachine: text('hc_machine').notNull(),
    hcSpace: text('hc_space').notNull(),
    hcTag: text('hc_tag').notNull(),
    hcAddress: text('hc_address'),
    workspacePath: text('workspace_path').notNull(),
    effectiveWorkspacePath: text('effective_workspace_path'),
    isolation: text('isolation').notNull().default('none'),
    inheritFrom: text('inherit_from'),
    client: text('client'),
    configJson: text('config_json'),
    sessionId: text('session_id'),
    rolloutPath: text('rollout_path'),
    sessionLaunchId: text('session_launch_id'),
    memoryLaunchAt: integer('memory_launch_at'),
    sessionBindingState: text('session_binding_state', {
      enum: ['confirmed', 'pending_new', 'conflict', 'child_view', 'invalid_child'],
    }),
    bindingVersion: integer('binding_version').notNull().default(0),
    sessionSequence: integer('session_sequence').notNull().default(0),
    sessionYamlPending: integer('session_yaml_pending', { mode: 'boolean' }).notNull().default(false),
    reconcileState: text('reconcile_state').notNull().default('missing'),
    /** Native hc-core status: idle | working | done | blocked | error */
    hcStatus: text('hc_status'),
    lastTurn: integer('last_turn').notNull().default(0),
    baseTreeRef: text('base_tree_ref'),
    lastTurnTreeRef: text('last_turn_tree_ref'),
    /** ADR-0007: normal | dispatcher | review */
    nodeRole: text('node_role').notNull().default('normal'),
    /** ADR-0007: normal | ephemeral */
    lifecycle: text('lifecycle').notNull().default('normal'),
    /** managed (spawned by Muho) | adopted (attached from existing hc terminal) */
    ownership: text('ownership').notNull().default('managed'),
    /** ADR-0007 D5: lightweight interrupt tag without creating a parallel Node State machine */
    interruptReason: text('interrupt_reason'),
    interruptedAt: integer('interrupted_at'),
    autoResumeAttempts: integer('auto_resume_attempts').notNull().default(0),
    /** Local Harness CLI version active when this node's terminal was launched/resumed. */
    harnessVersion: text('harness_version'),
    deliveryHold: text('delivery_hold'),
    idleReleasedAt: integer('idle_released_at'),
    /** Serialized NodePermissions JSON (e.g. `{ spawn_machines: 'self' | 'all' | string[] }`). */
    permissionsJson: text('permissions_json'),
    /** Monotonic token generation counter rotated on archive/delete to revoke old MUHO_NODE_TOKENs. */
    tokenGeneration: integer('token_generation').notNull().default(1),
    /** Globally unique ID minted on each real live completion (`done`); cleared on real live `working` or new execution. */
    completionId: text('completion_id'),
    /** Completion ID acknowledged by a human Operator/UI client. */
    seenCompletionId: text('seen_completion_id'),
  },
  (table) => [uniqueIndex('nodes_mission_id_idx').on(table.missionId, table.id)],
);

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  missionId: text('mission_id')
    .notNull()
    .references(() => missions.id, { onDelete: 'cascade' }),
  fromNode: text('from_node').notNull(),
  toNode: text('to_node').notNull(),
  content: text('content').notNull(),
  deliveryMode: text('delivery_mode').notNull().default('queued'),
  expectsReply: integer('expects_reply', { mode: 'boolean' }).notNull().default(false),
  status: text('status').notNull().default('pending'),
  targetTurn: integer('target_turn'),
  createdAt: integer('created_at').notNull(),
  deliveredAt: integer('delivered_at'),
});

export const subscriptions = sqliteTable('subscriptions', {
  id: text('id').primaryKey(),
  missionId: text('mission_id')
    .notNull()
    .references(() => missions.id, { onDelete: 'cascade' }),
  parentNode: text('parent_node').notNull(),
  childNode: text('child_node').notNull(),
  eventsJson: text('events_json').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull(),
});

export const events = sqliteTable('events', {
  id: text('id').primaryKey(),
  missionId: text('mission_id')
    .notNull()
    .references(() => missions.id, { onDelete: 'cascade' }),
  ts: integer('ts').notNull(),
  actorNode: text('actor_node').notNull(),
  targetNode: text('target_node'),
  kind: text('kind').notNull(),
  payloadJson: text('payload_json').notNull(),
});

export const inboxItems = sqliteTable('inbox_items', {
  id: text('id').primaryKey(),
  missionId: text('mission_id')
    .notNull()
    .references(() => missions.id, { onDelete: 'cascade' }),
  nodeId: text('node_id'),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  question: text('question').notNull().default(''),
  optionsJson: text('options_json'),
  status: text('status').notNull().default('open'),
  autoResolved: integer('auto_resolved', { mode: 'boolean' }).notNull().default(false),
  resolutionText: text('resolution_text'),
  createdAt: integer('created_at').notNull(),
  resolvedAt: integer('resolved_at'),
});

export const kanbanCards = sqliteTable(
  'kanban_cards',
  {
    id: text('id').notNull(),
    missionId: text('mission_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    status: text('status').notNull().default('todo'),
    priority: text('priority').notNull().default('P1'),
    assigneeNode: text('assignee_node'),
    complexity: text('complexity'),
    tMachine: text('t_machine'),
    tWorkspace: text('t_workspace'),
    dependsOnJson: text('depends_on_json').notNull().default('[]'),
    acceptanceType: text('acceptance_type').notNull().default('dispatcher_quick'),
    acceptanceCriteria: text('acceptance_criteria'),
    lifecycle: text('lifecycle').notNull().default('ephemeral'),
    requirementJson: text('requirement_json'),
    reworkCount: integer('rework_count').notNull().default(0),
    fieldsJson: text('fields_json').notNull().default('{}'),
    artifactsJson: text('artifacts_json').notNull().default('[]'),
    version: integer('version').notNull().default(1),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('kanban_mission_card_idx').on(table.missionId, table.id)],
);

export const sessionMirrors = sqliteTable(
  'session_mirrors',
  {
    missionId: text('mission_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    machine: text('machine').notNull(),
    remotePath: text('remote_path').notNull(),
    sessionId: text('session_id').notNull(),
    /** 1-based line offset for hc 0.1.23 file.read incremental mirroring */
    lineOffset: integer('line_offset').notNull().default(1),
    lastSyncedAt: integer('last_synced_at').notNull(),
  },
  (table) => [uniqueIndex('mirror_mission_node_idx').on(table.missionId, table.nodeId)],
);

/** ADR-0008: Session-centric archive ledger surviving node removal & mission deletion. */
export const archivedSessions = sqliteTable('archived_sessions', {
  archiveId: text('archive_id').primaryKey(),
  missionId: text('mission_id').notNull(),
  originMissionDeleted: integer('origin_mission_deleted', { mode: 'boolean' })
    .notNull()
    .default(false),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  tagsJson: text('tags_json').notNull().default('[]'),
  originNodeId: text('origin_node_id').notNull(),
  kanbanCardId: text('kanban_card_id'),
  client: text('client').notNull(),
  sessionId: text('session_id'),
  rolloutPath: text('rollout_path'),
  mirrorPath: text('mirror_path'),
  machine: text('machine').notNull(),
  workspacePath: text('workspace_path').notNull(),
  effectiveWorkspacePath: text('effective_workspace_path').notNull(),
  isolation: text('isolation').notNull().default('none'),
  worktreePreserved: integer('worktree_preserved', { mode: 'boolean' }).notNull().default(false),
  model: text('model'),
  effort: text('effort'),
  resumeMode: text('resume_mode').notNull().default('native'),
  archivedAt: integer('archived_at').notNull(),
});

/** Global Operator sessions running above all Missions in `$MUHO_HOME` (Operator CLI mode, no MUHO_NODE_TOKEN). */
export const operatorSessions = sqliteTable('operator_sessions', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  client: text('client').notNull(),
  model: text('model'),
  effort: text('effort'),
  cwd: text('cwd').notNull(),
  hcSpace: text('hc_space').notNull().default('_muho-operator'),
  hcTag: text('hc_tag').notNull(),
  hcAddress: text('hc_address'),
  hcStatus: text('hc_status').notNull().default('stopped'),
  sessionId: text('session_id'),
  harnessVersion: text('harness_version'),
  pauseId: text('pause_id'),
  epochTurns: integer('epoch_turns').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** ADR-0010: Per-client revocable Bearer tokens for multi-Desktop & CLI Server access. */
export const clientTokens = sqliteTable('client_tokens', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  clientMachineId: text('client_machine_id'),
  tokenHash: text('token_hash').notNull(),
  createdAt: integer('created_at').notNull(),
  lastUsedAt: integer('last_used_at'),
  revokedAt: integer('revoked_at'),
});

/** ADR-0011: Continuous IM-style timeline for the Global SuperAgent Router across session rotations. */
export const superagentEntries = sqliteTable('superagent_entries', {
  id: text('id').primaryKey(),
  replyToId: text('reply_to_id'),
  epochSessionId: text('epoch_session_id'),
  /** user | assistant | action | event */
  role: text('role').notNull(),
  /** chat | tool_loop | delivery_track | delegation_event | silent_ack | system */
  kind: text('kind').notNull().default('chat'),
  /** visible | folded */
  visibility: text('visibility').notNull().default('visible'),
  content: text('content').notNull().default(''),
  focusMissionId: text('focus_mission_id'),
  focusNodeId: text('focus_node_id'),
  linkedMessageId: text('linked_message_id'),
  metaJson: text('meta_json').notNull().default('{}'),
  createdAt: integer('created_at').notNull(),
});

export const superagentPrompts = sqliteTable('superagent_prompts', {
  entryId: text('entry_id').primaryKey().references(() => superagentEntries.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  requestHash: text('request_hash').notNull(),
  originEntryIds: text('origin_entry_ids', { mode: 'json' }).$type<string[]>().notNull(),
  prompt: text('prompt').notNull(),
  status: text('status', {
    enum: ['queued', 'sending', 'active', 'processed', 'unconfirmed', 'failed', 'interrupted'],
  }).notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  batchId: text('batch_id'),
  sessionId: text('session_id'),
  targetTurn: integer('target_turn'),
  covered: integer('covered', { mode: 'boolean' }).notNull().default(false),
  error: text('error'),
  createdAt: integer('created_at').notNull(),
}, (table) => [uniqueIndex('superagent_prompt_source_idx').on(table.source, table.dedupeKey)]);

/** ADR-0015: each execution round belongs to one Kanban card. */
export const taskRounds = sqliteTable('superagent_rounds', {
  id: text('id').primaryKey(),
  missionId: text('mission_id')
    .notNull()
    .references(() => missions.id, { onDelete: 'cascade' }),
  cardId: text('card_id').notNull(),
  revision: text('revision').notNull(),
  claimId: text('claim_id').notNull(),
  actionKey: text('action_key').notNull().unique(),
  requestHash: text('request_hash').notNull(),
  originIds: text('origin_ids', { mode: 'json' }).$type<string[]>().notNull(),
  targetNode: text('target_node').notNull(),
  selection: text('selection', { mode: 'json' })
    .$type<{
      goal: string;
      acceptance: string;
      reason: string;
      machine: string;
      workspace: string;
      required: string[];
      write: boolean;
      archiveId?: string;
      sessionId?: string | null;
      address?: string | null;
      effectivePath?: string;
      receipt?: string;
      trackId?: string;
      answerMessageId?: string;
      priorMessages?: string[];
    }>()
    .notNull(),
  messageId: text('message_id').unique(),
  phase: text('phase')
    .$type<'preparing' | 'sent' | 'returned' | 'cancelled' | 'superseded' | 'verified'>()
    .notNull(),
  result: text('result', { mode: 'json' }).$type<{
    conclusion: string;
    evidence: string;
    entryId?: string;
    coveredEntryIds?: string[];
    turn?: number;
  }>(),
  createdAt: integer('created_at').notNull(),
});

export const pendingRefs = sqliteTable('superagent_pending_refs', {
  entryId: text('entry_id')
    .primaryKey()
    .references(() => superagentEntries.id, { onDelete: 'cascade' }),
  originIds: text('origin_ids', { mode: 'json' }).$type<string[]>().notNull(),
  roundId: text('round_id'),
});

/** ADR-0011: Tracked background tasks delegated by SuperAgent for proactive settlement callbacks. */
export const superagentTracks = sqliteTable('superagent_tracks', {
  id: text('id').primaryKey(),
  missionId: text('mission_id')
    .notNull()
    .references(() => missions.id, { onDelete: 'cascade' }),
  nodeId: text('node_id').notNull(),
  originEntryId: text('origin_entry_id'),
  originEntryIds: text('origin_entry_ids', { mode: 'json' }).$type<string[]>(),
  sessionId: text('session_id'),
  actionKey: text('action_key').unique(),
  requestHash: text('request_hash'),
  linkedMessageId: text('linked_message_id'),
  baselineTurn: integer('baseline_turn').notNull().default(0),
  /** watching | settled | cancelled */
  status: text('status').notNull().default('watching'),
  createdAt: integer('created_at').notNull(),
  settledAt: integer('settled_at'),
});

/** Hourly rollup ledger for accurate 24h workspace busy time, runs, retries, and errors. */
export const activityHourly = sqliteTable(
  'activity_hourly',
  {
    bucketTs: integer('bucket_ts').notNull(),
    /** Mission id, or '_global' for SuperAgent / Operator activity. */
    missionId: text('mission_id').notNull(),
    /** Accumulated node-active wall time in ms (may exceed 3_600_000 across concurrent nodes). */
    busyMs: integer('busy_ms').notNull().default(0),
    runs: integer('runs').notNull().default(0),
    retries: integer('retries').notNull().default(0),
    errors: integer('errors').notNull().default(0),
    events: integer('events').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.bucketTs, table.missionId] })],
);
