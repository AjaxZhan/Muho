import type { HcClient, HcMachine } from '@muho/hc-client';
import type {
  MachineOverview,
  MachineSkillSyncState,
  MachineSkillsSummary,
  ManagedSkill,
} from '@muho/shared';
import * as dbSchema from '../db/schema.ts';
import type { SkillRegistry } from '../skills/skill-registry.ts';
import { skillAppliesToMachine } from '../skills/skill-registry.ts';
import type { MachineProbeSnapshot, SkillSyncService } from '../skills/skill-sync.ts';
import type { MissionStore } from '../storage/mission-store.ts';

function computeSummary(
  skills: ManagedSkill[],
  machine: string,
  states: MachineSkillSyncState[],
): MachineSkillsSummary {
  const summary: MachineSkillsSummary = {
    enabled: 0,
    synced: 0,
    pending: 0,
    conflict: 0,
    error: 0,
  };
  const byId = new Map(states.map((s) => [s.skill_id, s]));
  for (const skill of skills) {
    if (!skillAppliesToMachine(skill, machine)) continue;
    summary.enabled += 1;
    const st = byId.get(skill.id);
    if (!st || st.status === 'missing' || st.status === 'outdated' || st.status === 'offline') {
      summary.pending += 1;
    } else if (st.status === 'synced') {
      summary.synced += 1;
    } else if (st.status === 'conflict') {
      summary.conflict += 1;
    } else if (st.status === 'error') {
      summary.error += 1;
    }
  }
  return summary;
}

/**
 * Top-level Device / Machine domain aggregator (ADR-0009):
 * - Phase 1: Aggregates `hc` machine inventory, hub identification, active Muho nodes,
 *   detected Harnesses, and global Skill sync health.
 * - Phase 2 (future): Natural home for multi-machine file sync & GPU/memory/temperature telemetry.
 */
export class MachineService {
  readonly hc: HcClient;
  readonly store: MissionStore;
  readonly registry: SkillRegistry;
  readonly skillSync: SkillSyncService;

  constructor(options: {
    hc: HcClient;
    store: MissionStore;
    registry: SkillRegistry;
    skillSync: SkillSyncService;
  }) {
    this.hc = options.hc;
    this.store = options.store;
    this.registry = options.registry;
    this.skillSync = options.skillSync;
  }

  /**
   * Lists all known machines (`local` hub first, followed by `hc` remotes and any
   * offline machines referenced by Mission nodes). Probes online machines when `refresh` is true
   * or when no cached probe exists yet.
   */
  async listMachines(options?: { refresh?: boolean }): Promise<MachineOverview[]> {
    const refresh = options?.refresh ?? false;
    const [hcMachines, allNodes] = await Promise.all([
      this.hc.machineList().catch(() => [] as HcMachine[]),
      Promise.resolve(this.store.db.select().from(dbSchema.nodes).all()),
    ]);

    const skills = this.registry.listSkills();

    // Aggregate node counts per machine
    const nodeCounts = new Map<string, { active: number; total: number }>();
    for (const n of allNodes) {
      const cur = nodeCounts.get(n.hcMachine) ?? { active: 0, total: 0 };
      cur.total += 1;
      if (
        n.reconcileState === 'synced' ||
        n.hcStatus === 'working' ||
        n.hcStatus === 'idle' ||
        n.hcStatus === 'blocked'
      ) {
        cur.active += 1;
      }
      nodeCounts.set(n.hcMachine, cur);
    }

    // Build ordered machine list (`local` always pinned first)
    const machineMap = new Map<
      string,
      {
        name: string;
        isHub: boolean;
        state: 'connected' | 'connecting' | 'needs_login' | 'unreachable';
        target?: string | null;
        why?: string | null;
      }
    >();

    machineMap.set('local', {
      name: 'local',
      isHub: true,
      state: 'connected',
      target: 'localhost (Hub)',
      why: null,
    });

    for (const m of hcMachines) {
      if (m.name === 'local') {
        machineMap.set('local', {
          name: 'local',
          isHub: true,
          state: m.state,
          target: m.target ?? 'localhost (Hub)',
          why: m.why ?? null,
        });
        continue;
      }
      machineMap.set(m.name, {
        name: m.name,
        isHub: false,
        state: m.state,
        target: m.target ?? m.host ?? null,
        why: m.why ?? null,
      });
    }

    // Also include machines referenced in nodes that might currently be absent from hc machineList
    for (const machineName of nodeCounts.keys()) {
      if (!machineMap.has(machineName)) {
        machineMap.set(machineName, {
          name: machineName,
          isHub: false,
          state: 'unreachable',
          target: null,
          why: 'Not currently registered in hc',
        });
      }
    }

    const entries = Array.from(machineMap.values());
    const overviews = await Promise.all(
      entries.map(async (m): Promise<MachineOverview> => {
        const counts = nodeCounts.get(m.name) ?? { active: 0, total: 0 };
        let probe: MachineProbeSnapshot | null = this.skillSync.getCachedProbe(m.name);

        if (m.state === 'connected') {
          if (refresh || !probe || !probe.online) {
            probe = await this.skillSync.probeMachine(m.name);
          } else {
            // Reconcile cached probe against latest skill hashes (detect newly added/updated skills)
            probe = this.reconcileCachedProbeWithRegistry(m.name, probe, skills);
          }
        } else {
          // Offline machine: preserve last known harnesses/platform if cached, mark enabled skills offline
          const offlineStates: MachineSkillSyncState[] = skills.map((skill) => ({
            machine: m.name,
            skill_id: skill.id,
            status: skillAppliesToMachine(skill, m.name) ? 'offline' : 'disabled',
            remote_tree_hash:
              probe?.skill_states.find((s) => s.skill_id === skill.id)?.remote_tree_hash ?? null,
            expected_tree_hash: skill.tree_hash,
            harnesses: probe?.skill_states.find((s) => s.skill_id === skill.id)?.harnesses ?? [],
            synced_at: probe?.skill_states.find((s) => s.skill_id === skill.id)?.synced_at ?? null,
          }));
          return {
            name: m.name,
            is_hub: m.isHub,
            state: m.state,
            target: m.target ?? null,
            why: m.why ?? null,
            platform: probe?.platform ?? null,
            home_dir: probe?.home_dir ?? null,
            installed_harnesses: probe?.installed_harnesses ?? [],
            active_node_count: counts.active,
            total_node_count: counts.total,
            skills_summary: computeSummary(skills, m.name, offlineStates),
            skill_states: offlineStates,
            last_probed_at: probe?.probed_at ?? null,
          };
        }

        const states = probe.skill_states;
        return {
          name: m.name,
          is_hub: m.isHub,
          state: probe.online ? m.state : 'unreachable',
          target: m.target ?? null,
          why: probe.error ?? m.why ?? null,
          platform: probe.platform,
          home_dir: probe.home_dir,
          installed_harnesses: probe.installed_harnesses,
          active_node_count: counts.active,
          total_node_count: counts.total,
          skills_summary: computeSummary(skills, m.name, states),
          skill_states: states,
          last_probed_at: probe.probed_at,
        };
      }),
    );

    return overviews;
  }

  private reconcileCachedProbeWithRegistry(
    machine: string,
    cached: MachineProbeSnapshot,
    skills: ManagedSkill[],
  ): MachineProbeSnapshot {
    const byId = new Map(cached.skill_states.map((s) => [s.skill_id, s]));
    const updatedStates: MachineSkillSyncState[] = skills.map((skill) => {
      const prev = byId.get(skill.id);
      if (!skillAppliesToMachine(skill, machine)) {
        return {
          machine,
          skill_id: skill.id,
          status: 'disabled',
          remote_tree_hash: prev?.remote_tree_hash ?? null,
          expected_tree_hash: skill.tree_hash,
          harnesses: prev?.harnesses ?? [],
          synced_at: prev?.synced_at ?? null,
        };
      }
      if (!prev) {
        return {
          machine,
          skill_id: skill.id,
          status: 'missing',
          remote_tree_hash: null,
          expected_tree_hash: skill.tree_hash,
          harnesses: [],
          synced_at: null,
        };
      }
      if (prev.remote_tree_hash !== skill.tree_hash) {
        return {
          ...prev,
          expected_tree_hash: skill.tree_hash,
          status: prev.remote_tree_hash ? 'outdated' : 'missing',
        };
      }
      return prev;
    });

    return { ...cached, skill_states: updatedStates };
  }
}
