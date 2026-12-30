import { parseDocument } from 'yaml';
import {
  type KnowledgeRef,
  type MissionFile,
  MissionFileSchema,
  type MissionRecoveryConfig,
  type MissionSchedulerConfig,
  type MissionTemplate,
  MissionTemplateSchema,
  type OverleafBinding,
} from './schemas.ts';

/**
 * Parse and validate a mission.yaml string.
 * Enforces unique node IDs and valid parent references (no unknown parents or self-loops).
 */
export function parseMissionYaml(yamlText: string): MissionFile {
  const doc = parseDocument(yamlText);
  if (doc.errors.length > 0) {
    throw new Error(`Invalid YAML syntax: ${doc.errors[0].message}`);
  }
  const parsed = MissionFileSchema.parse(doc.toJS());
  const ids = new Set<string>();
  for (const node of parsed.nodes) {
    if (ids.has(node.id)) {
      throw new Error(`Duplicate node id in mission.yaml: "${node.id}"`);
    }
    ids.add(node.id);
  }
  for (const node of parsed.nodes) {
    if (node.parent !== null) {
      if (node.parent === node.id) {
        throw new Error(`Node "${node.id}" cannot set itself as parent`);
      }
      if (!ids.has(node.parent)) {
        throw new Error(`Node "${node.id}" references unknown parent "${node.parent}"`);
      }
    }
  }
  const binding = parsed.mission.overleaf;
  if (binding && parsed.mission.template !== 'research') {
    throw new Error('Overleaf requires a research Mission');
  }
  if (binding?.state === 'ready') {
    const node = parsed.nodes.find(item => item.id === binding.nodeId);
    if (
      !node?.agent || node.hc.machine !== binding.machine ||
      node.workspace.path !== binding.directory || node.workspace.isolation !== 'none' ||
      node.workspace.inherit_from
    ) {
      throw new Error('Ready Overleaf binding must match its maintainer workspace');
    }
  }
  return parsed;
}

/**
 * AST-preserving patch for runtime fields (e.g. hc.address / agent.session_id)
 * so user comments and formatting in mission.yaml are never destroyed.
 */
export function patchNodeRuntimeInYaml(
  yamlText: string,
  nodeId: string,
  patch: { address?: string | null; sessionId?: string | null },
): string {
  const doc = parseDocument(yamlText);
  const nodes = doc.get('nodes');
  if (!nodes || typeof nodes !== 'object' || !('items' in nodes)) {
    throw new Error('mission.yaml does not contain a nodes sequence');
  }

  const items = (nodes as { items: Array<{ get: (k: string) => unknown }> }).items;
  const idx = items.findIndex((item) => item.get('id') === nodeId);
  if (idx === -1) {
    throw new Error(`Node "${nodeId}" not found in mission.yaml`);
  }

  if (patch.address !== undefined) {
    const hcMap = doc.getIn(['nodes', idx, 'hc']) as { has?: (k: string) => boolean } | undefined;
    const key = hcMap?.has?.('pane_id') && !hcMap?.has?.('address') ? 'pane_id' : 'address';
    doc.setIn(['nodes', idx, 'hc', key], patch.address);
  }

  if (patch.sessionId !== undefined) {
    const agent = doc.getIn(['nodes', idx, 'agent']);
    if (agent === null || agent === undefined) {
      throw new Error(`Cannot set session_id on pure terminal node "${nodeId}"`);
    }
    doc.setIn(['nodes', idx, 'agent', 'session_id'], patch.sessionId);
  }

  return doc.toString();
}

/**
 * AST-preserving patch for Mission metadata, scheduler, and recovery blocks (ADR-0007 D1/D8).
 * Never alters `mission.id` and preserves all user YAML comments.
 */
export function patchMissionMetaInYaml(
  yamlText: string,
  patch: {
    name?: string;
    template?: MissionTemplate;
    overleaf?: OverleafBinding | null;
    background?: string;
    knowledge?: KnowledgeRef[];
    scheduler?: Partial<MissionSchedulerConfig>;
    recovery?: Partial<MissionRecoveryConfig>;
  },
): string {
  const parsedBefore = parseMissionYaml(yamlText);
  const doc = parseDocument(yamlText);

  if (patch.name !== undefined) {
    doc.setIn(['mission', 'name'], patch.name);
  }
  if (patch.template !== undefined) {
    const validTemplate = MissionTemplateSchema.parse(patch.template);
    doc.setIn(['mission', 'template'], validTemplate);
  }
  if (patch.overleaf === null || patch.template === 'general') {
    doc.deleteIn(['mission', 'overleaf']);
  } else if (patch.overleaf !== undefined) {
    doc.setIn(['mission', 'overleaf'], doc.createNode(patch.overleaf));
  }
  if (patch.background !== undefined) {
    doc.setIn(['mission', 'background'], patch.background);
  }
  if (patch.knowledge !== undefined) {
    doc.setIn(['mission', 'knowledge'], doc.createNode(patch.knowledge));
  }
  if (patch.scheduler !== undefined) {
    const mergedScheduler: MissionSchedulerConfig = {
      enabled: parsedBefore.scheduler?.enabled ?? false,
      dispatcher_node: parsedBefore.scheduler?.dispatcher_node ?? 'dispatcher',
      max_concurrent_nodes: parsedBefore.scheduler?.max_concurrent_nodes ?? 3,
      max_rework_rounds: parsedBefore.scheduler?.max_rework_rounds ?? 2,
      ...patch.scheduler,
    };
    if (doc.has('scheduler')) {
      for (const [k, v] of Object.entries(mergedScheduler)) {
        doc.setIn(['scheduler', k], v);
      }
    } else {
      doc.set('scheduler', doc.createNode(mergedScheduler));
    }
  }
  if (patch.recovery !== undefined) {
    const mergedRecovery: MissionRecoveryConfig = {
      auto_resume: parsedBefore.recovery?.auto_resume ?? false,
      max_attempts: parsedBefore.recovery?.max_attempts ?? 3,
      ...patch.recovery,
    };
    if (doc.has('recovery')) {
      for (const [k, v] of Object.entries(mergedRecovery)) {
        doc.setIn(['recovery', k], v);
      }
    } else {
      doc.set('recovery', doc.createNode(mergedRecovery));
    }
  }

  const out = doc.toString();
  // Validate resulting YAML strictly
  parseMissionYaml(out);
  return out;
}
