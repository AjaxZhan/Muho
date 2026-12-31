import { z } from 'zod';
import {
  HARNESS_CLIENT_IDS,
  HARNESS_TARGET_IDS,
  type HarnessClient,
  type HarnessTarget,
} from './harnesses.ts';

/** Native hc-core OSC 7501 terminal statuses (see GLOSSARY.md: Node State). */
export const HcNodeStatusSchema = z.enum(['idle', 'working', 'done', 'blocked', 'error']);
export type HcNodeStatus = z.infer<typeof HcNodeStatusSchema>;

/** Six-state Topology Reconciler classification (see docs/architecture/02-hc-bridge-and-reconcile.md). */
export const ReconcileStateSchema = z.enum([
  'synced',
  'missing',
  'stopped',
  'drifted',
  'machine_offline',
  'orphaned',
]);
export type ReconcileState = z.infer<typeof ReconcileStateSchema>;

export const HarnessClientSchema = z.enum(HARNESS_CLIENT_IDS);
export type { HarnessClient };

export const EffortLevelSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Effort level must be slug-safe');
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

export const WorkspaceIsolationSchema = z.enum(['none', 'git-worktree']);
export type WorkspaceIsolation = z.infer<typeof WorkspaceIsolationSchema>;

export const NodeRoleSchema = z.enum(['normal', 'dispatcher', 'review']);
export type NodeRole = z.infer<typeof NodeRoleSchema>;

export const NodeLifecycleSchema = z.enum(['normal', 'ephemeral']);
export type NodeLifecycle = z.infer<typeof NodeLifecycleSchema>;

export const NodeOwnershipSchema = z.enum(['managed', 'adopted']);
export type NodeOwnership = z.infer<typeof NodeOwnershipSchema>;

export const InterruptReasonSchema = z.enum(['network_or_sleep']);
export type InterruptReason = z.infer<typeof InterruptReasonSchema>;

export const CardComplexitySchema = z.enum(['low', 'medium', 'high']);
export type CardComplexity = z.infer<typeof CardComplexitySchema>;

export const CardAcceptanceTypeSchema = z.enum(['dispatcher_quick', 'review_agent', 'ask_human']);
export type CardAcceptanceType = z.infer<typeof CardAcceptanceTypeSchema>;

export const ArchiveResumeModeSchema = z.enum(['native', 'snapshot_only']);
export type ArchiveResumeMode = z.infer<typeof ArchiveResumeModeSchema>;

export const KnowledgeRefSchema = z.object({
  name: z.string().min(1),
  location: z.string().min(1),
});
export type KnowledgeRef = z.infer<typeof KnowledgeRefSchema>;

/**
 * Global model catalog entry (`$MUHO_HOME/models.yaml`, ADR-0007 D2).
 * Inherits user's native Harness provider/credentials—only annotates model_name, effort & description.
 */
export const GlobalModelProfileSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Model profile ID must be slug-safe'),
  client: HarnessClientSchema,
  model_name: z.string().min(1),
  effort: EffortLevelSchema.optional(),
  description: z.string().default(''),
});
export type GlobalModelProfile = z.infer<typeof GlobalModelProfileSchema>;

export const DispatcherDefaultsSchema = z.object({
  client: HarnessClientSchema.default('codex'),
  model: z.string().trim().min(1).optional(),
  effort: EffortLevelSchema.optional(),
});
export type DispatcherDefaults = z.infer<typeof DispatcherDefaultsSchema>;

export const OperatorDefaultsSchema = z.object({
  client: z.union([HarnessClientSchema, z.literal('terminal')]).default('codex'),
  model: z.string().trim().min(1).optional(),
  effort: EffortLevelSchema.optional(),
  cwd: z.string().trim().min(1).optional(),
});
export type OperatorDefaults = z.infer<typeof OperatorDefaultsSchema>;

/** ADR-0011: Global SuperAgent Router configuration persisted in `$MUHO_HOME/models.yaml`. */
export const SuperAgentConfigSchema = z.object({
  client: HarnessClientSchema.default('codex'),
  model: z.string().trim().min(1).optional(),
  effort: EffortLevelSchema.optional(),
  auto_rotate_turns: z.number().int().min(10).max(500).default(40),
  proactive_callbacks: z.boolean().default(true),
});
export type SuperAgentConfig = z.infer<typeof SuperAgentConfigSchema>;

export const GlossaryTriggerModifierSchema = z.enum(['meta', 'alt', 'shift', 'meta+alt']);
export type GlossaryTriggerModifier = z.infer<typeof GlossaryTriggerModifierSchema>;

export const GlossaryScopeSchema = z.enum(['mission', 'global']);
export type GlossaryScope = z.infer<typeof GlossaryScopeSchema>;

export const GlossaryStatusSchema = z.enum(['queued', 'explaining', 'done', 'error']);
export type GlossaryStatus = z.infer<typeof GlossaryStatusSchema>;

export const GlossaryDefaultsSchema = z.object({
  enabled: z.boolean().default(false),
  client: HarnessClientSchema.default('codex'),
  model: z.string().trim().min(1).optional(),
  effort: EffortLevelSchema.optional(),
  trigger_modifier: GlossaryTriggerModifierSchema.default('meta'),
  context_lines: z.number().int().min(0).max(30).default(8),
  default_scope: GlossaryScopeSchema.default('mission'),
  custom_instructions: z.string().max(1000).optional(),
});
export type GlossaryDefaults = z.infer<typeof GlossaryDefaultsSchema>;

export const GlossaryItemSchema = z.object({
  id: z.string().min(1),
  mission_id: z.string().nullable().default(null),
  term: z.string().min(1),
  normalized_term: z.string().min(1),
  status: GlossaryStatusSchema.default('queued'),
  context_snippet: z.string().default(''),
  source_node_id: z.string().nullable().default(null),
  source_client: z.string().nullable().default(null),
  source_workspace: z.string().nullable().default(null),
  user_note: z.string().default(''),
  summary: z.string().default(''),
  context_meaning: z.string().default(''),
  example: z.string().default(''),
  tags: z.array(z.string()).default([]),
  aliases: z.array(z.string()).default([]),
  explained_by_client: z.string().nullable().default(null),
  explained_by_model: z.string().nullable().default(null),
  error_message: z.string().nullable().default(null),
  user_edited: z.boolean().default(false),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  explained_at: z.number().int().nullable().default(null),
});
export type GlossaryItem = z.infer<typeof GlossaryItemSchema>;

export const GlobalModelsFileSchema = z.object({
  version: z.literal(1).default(1),
  dispatcher_defaults: DispatcherDefaultsSchema.optional(),
  operator_defaults: OperatorDefaultsSchema.optional(),
  superagent_defaults: SuperAgentConfigSchema.optional(),
  glossary_defaults: GlossaryDefaultsSchema.optional(),
  models: z.array(GlobalModelProfileSchema).default([]),
});
export type GlobalModelsFile = z.infer<typeof GlobalModelsFileSchema>;

/** Mission-level Kanban auto-dispatch configuration (ADR-0007 D1). */
export const MissionSchedulerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  dispatcher_node: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/)
    .default('dispatcher'),
  max_concurrent_nodes: z.number().int().min(1).max(64).default(3),
  max_rework_rounds: z.number().int().min(0).max(10).default(2),
});
export type MissionSchedulerConfig = z.infer<typeof MissionSchedulerConfigSchema>;

/** Mission-level network/sleep interruption auto-resume configuration (ADR-0007 D1/D5, independent of scheduler). */
export const MissionRecoveryConfigSchema = z.object({
  auto_resume: z.boolean().default(false),
  max_attempts: z.number().int().min(1).max(20).default(3),
});
export type MissionRecoveryConfig = z.infer<typeof MissionRecoveryConfigSchema>;

/**
 * hc coordinate for a Node.
 * Canonical key is `address`; `pane_id` is accepted as a backward-compatible alias.
 */
export const HcCoordinateSchema = z
  .object({
    machine: z.string().min(1),
    space: z.string().min(1),
    tag: z.string().min(1),
    address: z.string().nullable().optional(),
    pane_id: z.string().nullable().optional(),
  })
  .transform((raw) => ({
    machine: raw.machine,
    space: raw.space,
    tag: raw.tag,
    address: raw.address ?? raw.pane_id ?? null,
  }));
export type HcCoordinate = z.infer<typeof HcCoordinateSchema>;

export const WorkspaceConfigSchema = z.object({
  path: z.string().min(1),
  description: z.string().optional(),
  isolation: WorkspaceIsolationSchema.default('none'),
  inherit_from: z.string().min(1).optional(),
});
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

export const AgentConfigSchema = z.object({
  client: HarnessClientSchema,
  session_id: z.string().nullable().default(null),
  role: z.string().min(1),
  config: z
    .object({
      model: z.string().optional(),
      effort: EffortLevelSchema.optional(),
      sandbox: z.string().optional(),
      approval_policy: z.string().optional(),
    })
    .passthrough()
    .optional(),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const NodeSpawnMachinesSchema = z.union([
  z.literal('self'),
  z.literal('all'),
  z.array(z.string().min(1)).min(1),
]);
export type NodeSpawnMachines = z.infer<typeof NodeSpawnMachinesSchema>;

export const NodePermissionsSchema = z.object({
  /**
   * Machines this managed node is permitted to target in `muho spawn-terminal` / `muho delegate`.
   * Defaults to `'self'` (only the node's own `hc.machine`). Only Operators may grant broader access.
   */
  spawn_machines: NodeSpawnMachinesSchema.default('self'),
});
export type NodePermissions = z.infer<typeof NodePermissionsSchema>;

/** Evaluates whether a managed node is authorized to spawn/delegate onto `targetMachine`. */
export function isMachineAllowedForNode(
  node: { hc: { machine: string }; permissions?: NodePermissions | null },
  targetMachine: string,
): boolean {
  const policy = node.permissions?.spawn_machines ?? 'self';
  if (policy === 'all') return true;
  if (policy === 'self') return targetMachine === node.hc.machine;
  return policy.includes(targetMachine);
}

export const NodeConfigSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      'Node ID must contain only letters, digits, underscores, or hyphens',
    ),
  /** Optional human-readable display name shown in Web UI (falls back to `id` when unset). */
  name: z.string().min(1).optional(),
  description: z.string().default(''),
  parent: z.string().nullable().default(null),
  node_role: NodeRoleSchema.optional(),
  lifecycle: NodeLifecycleSchema.optional(),
  ownership: NodeOwnershipSchema.optional(),
  hc: HcCoordinateSchema,
  workspace: WorkspaceConfigSchema,
  agent: AgentConfigSchema.nullable().default(null),
  /** Operator-configured per-node privilege boundaries (defaults to `spawn_machines: 'self'`). */
  permissions: NodePermissionsSchema.optional(),
  /** Optional startup shell command for Pure Terminal nodes (`agent: null`), persisted for restart/reconcile. */
  cmd: z.string().min(1).optional(),
});
export type NodeConfig = z.infer<typeof NodeConfigSchema>;

export const MissionTemplateSchema = z.enum(['general', 'research']);
export type MissionTemplate = z.infer<typeof MissionTemplateSchema>;
export const DEFAULT_MISSION_TEMPLATE: MissionTemplate = 'general';

export function normalizeMissionTemplate(value: unknown): MissionTemplate {
  return value === 'research' ? 'research' : 'general';
}

export const OverleafConfigSchema = z.object({
  projectUrl: z.string().trim().min(1),
  machine: z.string().trim().min(1),
  directory: z.string().trim().min(1),
  nodeId: NodeConfigSchema.shape.id.optional(),
  intervalMinutes: z.number().int().refine(value => [0, 5, 15, 30, 60].includes(value)).default(15),
  autoSync: z.boolean().default(false),
}).strict();
export type OverleafConfig = z.infer<typeof OverleafConfigSchema>;

export const OverleafBindingSchema = OverleafConfigSchema.extend({
  nodeId: NodeConfigSchema.shape.id,
  generation: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  state: z.enum(['ready', 'paused', 'error', 'pending']),
  projectName: z.string().optional(),
  error: z.string().optional(),
  rootDoc: z.string().optional(),
});
export type OverleafBinding = z.infer<typeof OverleafBindingSchema>;

export const MissionFileSchema = z.object({
  version: z.literal(1).default(1),
  mission: z.object({
    id: z
      .string()
      .min(1)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Mission ID must be slug-safe'),
    name: z.string().min(1),
    template: MissionTemplateSchema.default('general'),
    overleaf: OverleafBindingSchema.nullish(),
    background: z.string().default(''),
    knowledge: z.array(KnowledgeRefSchema).optional(),
  }),
  scheduler: MissionSchedulerConfigSchema.optional(),
  recovery: MissionRecoveryConfigSchema.optional(),
  nodes: z.array(NodeConfigSchema).default([]),
  shared: z
    .object({
      dir: z.string().default('shared'),
    })
    .default({ dir: 'shared' }),
});
export type MissionFile = z.infer<typeof MissionFileSchema>;
export type MissionFileInput = z.input<typeof MissionFileSchema>;

export const MessageRelationSchema = z.enum([
  'user',
  'operator',
  'parent',
  'child',
  'peer',
  'system',
]);
export type MessageRelation = z.infer<typeof MessageRelationSchema>;

export const MessageKindSchema = z.enum(['task', 'report', 'request', 'review', 'steer', 'notice']);
export type MessageKind = z.infer<typeof MessageKindSchema>;

export const KanbanCardSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.string().min(1).default('todo'),
  priority: z.enum(['P0', 'P1', 'P2']).default('P1'),
  assignee_node: z.string().nullable().default(null),
  complexity: CardComplexitySchema.nullable().default(null),
  t_machine: z.string().nullable().default(null),
  t_workspace: z.string().nullable().default(null),
  depends_on: z.array(z.string().min(1)).default([]),
  acceptance_type: CardAcceptanceTypeSchema.default('dispatcher_quick'),
  acceptance_criteria: z
    .union([z.string(), z.array(z.string()).transform((items) => items.join('\n'))])
    .nullable()
    .default(null),
  lifecycle: NodeLifecycleSchema.default('ephemeral'),
  rework_count: z.number().int().nonnegative().default(0),
  fields: z.record(z.string(), z.unknown()).default({}),
  artifacts: z.array(z.string()).default([]),
  version: z.number().int().nonnegative().default(1),
  updated_at: z.string(),
});
export type KanbanCard = z.infer<typeof KanbanCardSchema>;

/** Session-centric archive record (ADR-0008). */
export const ArchivedSessionSchema = z.object({
  archive_id: z.string().min(1),
  mission_id: z.string().min(1),
  origin_mission_deleted: z.boolean().default(false),
  title: z.string().min(1),
  summary: z.string().default(''),
  tags: z.array(z.string()).default([]),
  origin_node_id: z.string().min(1),
  kanban_card_id: z.string().nullable().default(null),
  client: HarnessClientSchema,
  session_id: z.string().nullable().default(null),
  rollout_path: z.string().nullable().default(null),
  mirror_path: z.string().nullable().default(null),
  machine: z.string().min(1),
  workspace_path: z.string().min(1),
  effective_workspace_path: z.string().min(1),
  isolation: WorkspaceIsolationSchema.default('none'),
  worktree_preserved: z.boolean().default(false),
  model: z.string().nullable().default(null),
  effort: EffortLevelSchema.nullable().default(null),
  resume_mode: ArchiveResumeModeSchema.default('native'),
  archived_at: z.string(),
});
export type ArchivedSession = z.infer<typeof ArchivedSessionSchema>;

/** ADR-0009: Top-level Device/Machine domain & Global Skill Sync schemas. */
export const SkillIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/, 'Skill ID must be alphanumeric/._- (1-64 chars)');

export const SkillSourceSchema = z.object({
  type: z.enum(['builtin', 'git', 'local_copy', 'manual']),
  repo_url: z.string().optional(),
  subpath: z.string().optional(),
  ref: z.string().optional(),
  commit: z.string().optional(),
  local_origin: z.string().optional(),
});
export type SkillSource = z.infer<typeof SkillSourceSchema>;

export const ManagedSkillSchema = z.object({
  id: SkillIdSchema,
  name: z.string().min(1),
  description: z.string().default(''),
  builtin: z.boolean().default(false),
  enabled: z.boolean().default(true),
  source: SkillSourceSchema,
  file_count: z.number().int().nonnegative().default(0),
  total_bytes: z.number().int().nonnegative().default(0),
  tree_hash: z.string().default(''),
  target_machines: z.union([z.literal('all'), z.array(z.string().min(1))]).default('all'),
  updated_at: z.string(),
});
export type ManagedSkill = z.infer<typeof ManagedSkillSchema>;

export const SkillRegistryFileSchema = z.object({
  version: z.literal(1).default(1),
  skills: z.array(ManagedSkillSchema).default([]),
});
export type SkillRegistryFile = z.infer<typeof SkillRegistryFileSchema>;

export const HarnessTargetSchema = z.enum(HARNESS_TARGET_IDS);
export type { HarnessTarget };

export const HarnessLinkStatusSchema = z.enum([
  'synced',
  'local_unmanaged',
  'outdated',
  'missing',
  'removed',
  'error',
]);
export type HarnessLinkStatus = z.infer<typeof HarnessLinkStatusSchema>;

export const HarnessSkillLinkStateSchema = z.object({
  harness: HarnessTargetSchema,
  target_path: z.string(),
  status: HarnessLinkStatusSchema,
  detail: z.string().optional(),
});
export type HarnessSkillLinkState = z.infer<typeof HarnessSkillLinkStateSchema>;

export const MachineSkillStatusSchema = z.enum([
  'synced',
  'outdated',
  'missing',
  'offline',
  'disabled',
  'conflict',
  'error',
]);
export type MachineSkillStatus = z.infer<typeof MachineSkillStatusSchema>;

export const MachineSkillSyncStateSchema = z.object({
  machine: z.string().min(1),
  skill_id: z.string().min(1),
  status: MachineSkillStatusSchema,
  remote_tree_hash: z.string().nullable().default(null),
  expected_tree_hash: z.string().default(''),
  harnesses: z.array(HarnessSkillLinkStateSchema).default([]),
  synced_at: z.string().nullable().default(null),
  error: z.string().optional(),
});
export type MachineSkillSyncState = z.infer<typeof MachineSkillSyncStateSchema>;

export const MachineSkillsSummarySchema = z.object({
  enabled: z.number().int().nonnegative().default(0),
  synced: z.number().int().nonnegative().default(0),
  pending: z.number().int().nonnegative().default(0),
  conflict: z.number().int().nonnegative().default(0),
  error: z.number().int().nonnegative().default(0),
});
export type MachineSkillsSummary = z.infer<typeof MachineSkillsSummarySchema>;

export const MachineOverviewSchema = z.object({
  name: z.string().min(1),
  connection_control: z.enum(['enabled', 'disabled', 'unconfirmed']).optional(),
  is_hub: z.boolean().default(false),
  state: z.enum(['connected', 'connecting', 'needs_login', 'unreachable']),
  target: z.string().nullable().optional(),
  host: z.string().nullable().optional(),
  hc_version: z.string().nullable().optional(),
  via: z.boolean().default(false),
  temporary: z.boolean().default(false),
  session: z.string().nullable().optional(),
  since_ms: z.number().nullable().optional(),
  keeps_running_after_logout: z.boolean().nullable().optional(),
  why: z.string().nullable().optional(),
  platform: z.string().nullable().optional(),
  home_dir: z.string().nullable().optional(),
  installed_harnesses: z.array(HarnessClientSchema).default([]),
  active_node_count: z.number().int().nonnegative().default(0),
  total_node_count: z.number().int().nonnegative().default(0),
  skills_summary: MachineSkillsSummarySchema,
  skill_states: z.array(MachineSkillSyncStateSchema).default([]),
  last_probed_at: z.string().nullable().default(null),
});
export type MachineOverview = z.infer<typeof MachineOverviewSchema>;

export const SshHostSuggestionSchema = z.object({
  alias: z.string().min(1),
  hostname: z.string().nullable().default(null),
  user: z.string().nullable().default(null),
  port: z.number().int().positive().nullable().default(null),
  already_added: z.boolean().default(false),
});
export type SshHostSuggestion = z.infer<typeof SshHostSuggestionSchema>;

export const MachineGpuProcessSchema = z.object({
  pid: z.number().int().nonnegative(),
  name: z.string(),
  memory_bytes: z.number().nonnegative().nullable().default(null),
});
export type MachineGpuProcess = z.infer<typeof MachineGpuProcessSchema>;

export const MachineGpuInfoSchema = z.object({
  index: z.number().int().nonnegative(),
  name: z.string(),
  vendor: z.enum(['nvidia', 'amd', 'apple', 'intel', 'other']).default('other'),
  driver_version: z.string().nullable().default(null),
  utilization_percent: z.number().min(0).max(100).nullable().default(null),
  memory_used_bytes: z.number().nonnegative().nullable().default(null),
  memory_total_bytes: z.number().nonnegative().nullable().default(null),
  temperature_c: z.number().nullable().default(null),
  power_draw_w: z.number().nonnegative().nullable().default(null),
  power_limit_w: z.number().nonnegative().nullable().default(null),
  cores: z.number().int().positive().nullable().default(null),
  processes: z.array(MachineGpuProcessSchema).default([]),
});
export type MachineGpuInfo = z.infer<typeof MachineGpuInfoSchema>;

export const MachineDiskInfoSchema = z.object({
  mount: z.string(),
  filesystem: z.string(),
  total_bytes: z.number().nonnegative(),
  used_bytes: z.number().nonnegative(),
  available_bytes: z.number().nonnegative(),
  usage_percent: z.number().min(0).max(100),
});
export type MachineDiskInfo = z.infer<typeof MachineDiskInfoSchema>;

export const MachineProcessInfoSchema = z.object({
  pid: z.number().int().nonnegative(),
  user: z.string(),
  cpu_percent: z.number().nonnegative(),
  mem_percent: z.number().nonnegative(),
  rss_bytes: z.number().nonnegative(),
  state: z.string().nullable().default(null),
  elapsed: z.string().nullable().default(null),
  name: z.string(),
  command: z.string(),
});
export type MachineProcessInfo = z.infer<typeof MachineProcessInfoSchema>;

export const MachineTelemetrySchema = z.object({
  machine: z.string().min(1),
  collected_at: z.string(),
  online: z.boolean(),
  error: z.string().nullable().optional(),
  system: z.object({
    hostname: z.string().nullable().default(null),
    model: z.string().nullable().default(null),
    os_name: z.string().nullable().default(null),
    kernel: z.string().nullable().default(null),
    arch: z.string().nullable().default(null),
    uptime_seconds: z.number().nonnegative().nullable().default(null),
    ip_addresses: z.array(z.string()).default([]),
    username: z.string().nullable().default(null),
  }),
  cpu: z.object({
    model: z.string().nullable().default(null),
    cores_logical: z.number().int().positive().nullable().default(null),
    cores_physical: z.number().int().positive().nullable().default(null),
    usage_percent: z.number().min(0).max(100).nullable().default(null),
    user_percent: z.number().min(0).max(100).nullable().default(null),
    system_percent: z.number().min(0).max(100).nullable().default(null),
    load_avg: z.tuple([z.number(), z.number(), z.number()]).nullable().default(null),
  }),
  memory: z.object({
    total_bytes: z.number().nonnegative().nullable().default(null),
    used_bytes: z.number().nonnegative().nullable().default(null),
    available_bytes: z.number().nonnegative().nullable().default(null),
    usage_percent: z.number().min(0).max(100).nullable().default(null),
    swap_total_bytes: z.number().nonnegative().nullable().default(null),
    swap_used_bytes: z.number().nonnegative().nullable().default(null),
  }),
  gpus: z.array(MachineGpuInfoSchema).default([]),
  disks: z.array(MachineDiskInfoSchema).default([]),
  processes: z.array(MachineProcessInfoSchema).default([]),
  process_count: z.number().int().nonnegative().nullable().default(null),
});
export type MachineTelemetry = z.infer<typeof MachineTelemetrySchema>;

export const GitInspectedSkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  subpath: z.string().min(1),
  file_count: z.number().int().nonnegative(),
  total_bytes: z.number().int().nonnegative(),
  already_managed: z.boolean().default(false),
});
export type GitInspectedSkill = z.infer<typeof GitInspectedSkillSchema>;

export const LocalSkillCandidateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  path: z.string().min(1),
  source_dir: z.string().min(1),
  file_count: z.number().int().nonnegative(),
  total_bytes: z.number().int().nonnegative(),
  already_managed: z.boolean().default(false),
});
export type LocalSkillCandidate = z.infer<typeof LocalSkillCandidateSchema>;

// ============================================================================
// ADR-0010: Client / Server Multi-Server Profiles, Identity & Revocable Tokens
// ============================================================================

export const ServerIdentitySchema = z.object({
  server_id: z.string().min(1),
  machine_id: z.string().min(1),
  display_name: z.string().min(1),
});
export type ServerIdentity = z.infer<typeof ServerIdentitySchema>;

export const ServerTransportSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('ssh-tunnel'),
    ssh_host: z.string().min(1),
    remote_port: z.number().int().min(1).max(65535).default(3721),
  }),
  z.object({
    mode: z.literal('direct'),
    url: z.string().url(),
    tls_sha256: z.string().min(32).nullable().optional(),
  }),
]);
export type ServerTransport = z.infer<typeof ServerTransportSchema>;

export const ServerProfileSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'Server ID must be alphanumeric with ._-'),
  name: z.string().min(1).max(120),
  kind: z.enum(['local', 'remote']),
  transport: ServerTransportSchema.optional(),
  credential_ref: z.string().min(1).optional(),
  server_id: z.string().min(1).optional(),
  machine_id: z.string().min(1).optional(),
  display_name: z.string().min(1).optional(),
});
export type ServerProfile = z.infer<typeof ServerProfileSchema>;

export const ServersConfigSchema = z.object({
  version: z.literal(1).default(1),
  active_server: z.string().min(1).default('local'),
  servers: z.array(ServerProfileSchema).default([]),
});
export type ServersConfig = z.infer<typeof ServersConfigSchema>;

export const ClientTokenInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  client_machine_id: z.string().nullable(),
  created_at: z.number().int(),
  last_used_at: z.number().int().nullable(),
  revoked_at: z.number().int().nullable(),
  active: z.boolean(),
});
export type ClientTokenInfo = z.infer<typeof ClientTokenInfoSchema>;

export const PairingPayloadSchema = z.object({
  url: z.string().url(),
  code: z.string().min(16),
  server_id: z.string().min(1),
  display_name: z.string().min(1).optional(),
  tls_sha256: z.string().min(32).optional(),
});
export type PairingPayload = z.infer<typeof PairingPayloadSchema>;

// ============================================================================
// ADR-0011: Global SuperAgent Router, Live Attention & Quiet Communication
// ============================================================================

export const MessageDeliveryStatusSchema = z.enum([
  'pending',
  'queued',
  'delivering',
  'delivered',
  'cancelled',
  'unconfirmed',
  'failed',
]);
export type MessageDeliveryStatus = z.infer<typeof MessageDeliveryStatusSchema>;

export const SuperAgentMentionSchema = z.object({
  raw: z.string().min(1),
  kind: z.enum(['mission', 'node']).optional(),
  mission_id: z.string().min(1),
  node_id: z.string().min(1).nullable().optional(),
});
export type SuperAgentMention = z.infer<typeof SuperAgentMentionSchema>;

export const SuperAgentEntryRoleSchema = z.enum(['user', 'assistant', 'action', 'event']);
export type SuperAgentEntryRole = z.infer<typeof SuperAgentEntryRoleSchema>;

export const SuperAgentEntryKindSchema = z.enum([
  'chat',
  'tool_loop',
  'delivery_track',
  'delegation_event',
  'silent_ack',
  'system',
]);
export type SuperAgentEntryKind = z.infer<typeof SuperAgentEntryKindSchema>;

export const SuperAgentEntryVisibilitySchema = z.enum(['visible', 'folded']);
export type SuperAgentEntryVisibility = z.infer<typeof SuperAgentEntryVisibilitySchema>;

export const SuperAgentEntrySchema = z.object({
  id: z.string().min(1),
  reply_to_id: z.string().nullable().default(null),
  epoch_session_id: z.string().nullable().default(null),
  role: SuperAgentEntryRoleSchema,
  kind: SuperAgentEntryKindSchema.default('chat'),
  visibility: SuperAgentEntryVisibilitySchema.default('visible'),
  content: z.string().default(''),
  focus_mission_id: z.string().nullable().default(null),
  focus_node_id: z.string().nullable().default(null),
  linked_message_id: z.string().nullable().default(null),
  meta: z.record(z.string(), z.unknown()).default({}),
  created_at: z.number().int(),
});
export type SuperAgentEntry = z.infer<typeof SuperAgentEntrySchema>;

export const SuperAgentTrackStatusSchema = z.enum(['watching', 'settled', 'cancelled']);
export type SuperAgentTrackStatus = z.infer<typeof SuperAgentTrackStatusSchema>;

export const SuperAgentTrackSchema = z.object({
  id: z.string().min(1),
  mission_id: z.string().min(1),
  node_id: z.string().min(1),
  origin_entry_id: z.string().nullable().default(null),
  origin_entry_ids: z.array(z.string().min(1)).optional(),
  session_id: z.string().nullable().optional(),
  linked_message_id: z.string().nullable().default(null),
  baseline_turn: z.number().int().nonnegative().default(0),
  status: SuperAgentTrackStatusSchema.default('watching'),
  created_at: z.number().int(),
  settled_at: z.number().int().nullable().default(null),
});
export type SuperAgentTrack = z.infer<typeof SuperAgentTrackSchema>;

export const SuperAgentRuntimeStateSchema = z.object({
  pause_id: z.string().nullable().optional(),
  queued_prompts: z.number().int().nonnegative().optional(),
  client: HarnessClientSchema,
  model: z.string().nullable().default(null),
  effort: z.string().nullable().default(null),
  cwd: z.string().min(1),
  hc_space: z.string().min(1),
  hc_tag: z.string().min(1),
  hc_address: z.string().nullable().default(null),
  hc_status: z.enum(['idle', 'working', 'done', 'blocked', 'error', 'stopped']).default('stopped'),
  session_id: z.string().nullable().default(null),
  epoch_turns: z.number().int().nonnegative().default(0),
  auto_rotate_turns: z.number().int().min(10).max(500).default(40),
  proactive_callbacks: z.boolean().default(true),
  active_tracks: z.number().int().nonnegative().default(0),
  agent_lost: z.boolean().default(false),
  agent_lost_reason: z.string().nullable().default(null),
  harness_version: z.string().nullable().optional(),
  installed_harness_version: z.string().nullable().optional(),
  latest_harness_version: z.string().nullable().optional(),
  harness_version_stale: z.boolean().optional(),
});
export type SuperAgentRuntimeState = z.infer<typeof SuperAgentRuntimeStateSchema>;
