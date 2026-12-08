import { z } from 'zod';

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

export const HarnessClientSchema = z.enum(['codex', 'claude', 'agy', 'pi']);
export type HarnessClient = z.infer<typeof HarnessClientSchema>;

export const WorkspaceIsolationSchema = z.enum(['none', 'git-worktree']);
export type WorkspaceIsolation = z.infer<typeof WorkspaceIsolationSchema>;

export const KnowledgeRefSchema = z.object({
  name: z.string().min(1),
  location: z.string().min(1),
});
export type KnowledgeRef = z.infer<typeof KnowledgeRefSchema>;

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
      effort: z.enum(['low', 'medium', 'high']).optional(),
      sandbox: z.string().optional(),
      approval_policy: z.string().optional(),
    })
    .passthrough()
    .optional(),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const NodeConfigSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      'Node ID must contain only letters, digits, underscores, or hyphens',
    ),
  description: z.string().default(''),
  parent: z.string().nullable().default(null),
  hc: HcCoordinateSchema,
  workspace: WorkspaceConfigSchema,
  agent: AgentConfigSchema.nullable().default(null),
});
export type NodeConfig = z.infer<typeof NodeConfigSchema>;

export const MissionFileSchema = z.object({
  version: z.literal(1).default(1),
  mission: z.object({
    id: z
      .string()
      .min(1)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Mission ID must be slug-safe'),
    name: z.string().min(1),
    background: z.string().default(''),
    knowledge: z.array(KnowledgeRefSchema).optional(),
  }),
  nodes: z.array(NodeConfigSchema).default([]),
  shared: z
    .object({
      dir: z.string().default('shared'),
    })
    .default({ dir: 'shared' }),
});
export type MissionFile = z.infer<typeof MissionFileSchema>;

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
  fields: z.record(z.string(), z.unknown()).default({}),
  artifacts: z.array(z.string()).default([]),
  version: z.number().int().nonnegative().default(1),
  updated_at: z.string(),
});
export type KanbanCard = z.infer<typeof KanbanCardSchema>;
