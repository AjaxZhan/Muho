import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HcClient, HcMachine, HcMachineAddParams } from '@muho/hc-client';
import type {
  MachineOverview,
  MachineSkillSyncState,
  MachineSkillsSummary,
  MachineTelemetry,
  ManagedSkill,
  SshHostSuggestion,
} from '@muho/shared';
import { eq } from 'drizzle-orm';
import { validateSshTarget } from '../ports/port-tunnel.ts';
import * as dbSchema from '../db/schema.ts';
import type { SkillRegistry } from '../skills/skill-registry.ts';
import { skillAppliesToMachine } from '../skills/skill-registry.ts';
import type { MachineProbeSnapshot, SkillSyncService } from '../skills/skill-sync.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import { MachineTelemetryService } from './telemetry.ts';

export class MachineOperationError extends Error {
  readonly status: number;
  readonly kind: string;
  readonly details?: Record<string, unknown>;

  constructor(options: {
    status: number;
    kind: string;
    message: string;
    details?: Record<string, unknown>;
  }) {
    super(options.message);
    this.name = 'MachineOperationError';
    this.status = options.status;
    this.kind = options.kind;
    this.details = options.details;
  }
}

const VALID_MACHINE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function sshTarget(machine: HcMachine | undefined): string | null {
  if (!machine?.target || machine.via || machine.target.startsWith('net:')) return null;
  return validateSshTarget(machine.target);
}

export function parseSshConfigHosts(
  content: string,
  existingMachineNames: Set<string>,
): SshHostSuggestion[] {
  const results: SshHostSuggestion[] = [];
  const seen = new Set<string>();

  interface PendingBlock {
    aliases: string[];
    hostname: string | null;
    user: string | null;
    port: number | null;
  }

  let current: PendingBlock | null = null;

  const flush = () => {
    if (!current) return;
    for (const alias of current.aliases) {
      if (!alias || alias === 'local' || seen.has(alias)) continue;
      seen.add(alias);
      results.push({
        alias,
        hostname: current.hostname,
        user: current.user,
        port: current.port,
        already_added: existingMachineNames.has(alias),
      });
    }
    current = null;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const stripped = rawLine.replace(/#.*$/, '').trim();
    if (!stripped) continue;
    const match = stripped.match(/^(\S+)[\s=]+(.+)$/);
    if (!match) continue;
    const directive = (match[1] ?? '').toLowerCase();
    const value = (match[2] ?? '').trim();

    if (directive === 'host') {
      flush();
      const aliases = value
        .split(/\s+/)
        .map((a) => a.trim())
        .filter((a) => Boolean(a) && !a.includes('*') && !a.includes('?') && !a.startsWith('!'));
      current = aliases.length > 0 ? { aliases, hostname: null, user: null, port: null } : null;
    } else if (directive === 'match') {
      flush();
    } else if (current) {
      if (directive === 'hostname' && !current.hostname) {
        current.hostname = value;
      } else if (directive === 'user' && !current.user) {
        current.user = value;
      } else if (directive === 'port' && current.port === null) {
        const parsedPort = Number.parseInt(value, 10);
        if (Number.isFinite(parsedPort) && parsedPort > 0) {
          current.port = parsedPort;
        }
      }
    }
  }
  flush();

  return results;
}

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
  readonly telemetry: MachineTelemetryService;
  private readonly sshConfigPath?: string;
  private readonly stopTransports?: (name: string, target: string) => Promise<void>;
  private inventoryChange: Promise<void> = Promise.resolve();

  constructor(options: {
    hc: HcClient;
    store: MissionStore;
    registry: SkillRegistry;
    skillSync: SkillSyncService;
    telemetry?: MachineTelemetryService;
    sshConfigPath?: string;
    stopTransports?: (name: string, target: string) => Promise<void>;
  }) {
    this.hc = options.hc;
    this.store = options.store;
    this.registry = options.registry;
    this.skillSync = options.skillSync;
    this.telemetry = options.telemetry ?? new MachineTelemetryService({ hc: options.hc });
    this.sshConfigPath = options.sshConfigPath;
    this.stopTransports = options.stopTransports;
  }

  // hc can infer names on add, and rename touches two names. Serialize inventory changes
  // so that a delayed reply cannot re-register a machine after a successful shutdown.
  private changeInventory<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.inventoryChange.then(operation);
    this.inventoryChange = result.then(() => {}, () => {});
    return result;
  }

  private savedMachine(name: string) {
    return this.store.db.select().from(dbSchema.disabledMachines)
      .where(eq(dbSchema.disabledMachines.name, name)).get();
  }

  isDisabled(name: string): boolean {
    return name !== 'local' && Boolean(this.savedMachine(name));
  }

  requireEnabled(name: string): void {
    if (this.isDisabled(name)) {
      throw new MachineOperationError({
        status: 409, kind: 'machine_disabled',
        message: '设备连接已关闭，请在设备管理中手动开启连接。',
      });
    }
  }

  private forgetSavedMachine(name: string): void {
    this.store.db.delete(dbSchema.disabledMachines).where(eq(dbSchema.disabledMachines.name, name)).run();
  }

  async restoreDisabledMachines(): Promise<void> {
    for (const saved of this.store.db.select().from(dbSchema.disabledMachines).all()) {
      try {
        await this.disableMachine(saved.name);
      } catch (err) {
        console.warn('[muho] Could not confirm machine shutdown', saved.name, err);
      }
    }
  }

  disableMachine(name: string) {
    return this.changeInventory(() => this.disableMachineUnlocked(name));
  }

  private async disableMachineUnlocked(name: string) {
    if (name === 'local' || !this.hc.machineRm || !this.hc.machineAdd || !this.stopTransports) {
      throw new MachineOperationError({ status: 400, kind: 'unsupported', message: '仅支持 SSH 执行机。' });
    }
    const saved = this.savedMachine(name);
    const inventory = await this.hc.machineList();
    const machine = inventory.find((m) => m.name === name);
    const target = saved?.target ?? sshTarget(machine);
    if (!target || (machine && sshTarget(machine) !== target)) {
      throw new MachineOperationError({
        status: 409, kind: 'machine_changed', message: '无法确认 SSH 执行机的地址，请刷新设备列表。',
      });
    }
    if (inventory.some((m) => m.name !== name && sshTarget(m) === target)) {
      throw new MachineOperationError({
        status: 409, kind: 'duplicate_target', message: '其他设备也使用该 SSH 地址，请先移除重复的设备。',
      });
    }
    // Persist before forgetting the hc entry. Crashes leave a retryable shutdown,
    // never a lost profile or an automatic machine.add on the next startup.
    this.store.db.insert(dbSchema.disabledMachines).values({
      name, target, session: machine?.session ?? null, temporary: Boolean(machine?.temporary),
    }).onConflictDoUpdate({ target: dbSchema.disabledMachines.name, set: { confirmed: false } }).run();
    this.skillSync.clearCachedProbe(name);
    this.telemetry.clearCache(name);
    const stopped = await Promise.allSettled([
      this.stopTransports(name, target),
      machine ? this.hc.machineRm(name) : Promise.resolve(),
    ]);
    for (const result of stopped) {
      if (result.status === 'rejected') throw result.reason;
    }
    if ((await this.hc.machineList()).some((m) => m.name === name)) {
      throw new MachineOperationError({
        status: 409, kind: 'shutdown_unconfirmed', message: '设备仍在 hc 连接清单中，请重试关闭连接。',
      });
    }
    this.store.db.update(dbSchema.disabledMachines).set({ confirmed: true })
      .where(eq(dbSchema.disabledMachines.name, name)).run();
  }

  enableMachine(name: string) {
    return this.changeInventory(async () => {
      const saved = this.savedMachine(name);
      if (!saved?.confirmed || !this.hc.machineAdd || name === 'local') {
        throw new MachineOperationError({
          status: 409, kind: 'machine_changed', message: '请刷新设备列表并确认关闭状态。',
        });
      }
      // A timed-out add might already have taken effect. Never show "disabled" until
      // we have rechecked hc and rolled back any partially registered profile.
      this.store.db.update(dbSchema.disabledMachines).set({ confirmed: false })
        .where(eq(dbSchema.disabledMachines.name, name)).run();
      try {
        const machine = await this.hc.machineAdd({
          name, target: saved.target, session: saved.session ?? undefined, temporary: saved.temporary,
        });
        this.forgetSavedMachine(name);
        return machine;
      } catch (err) {
        await this.disableMachineUnlocked(name);
        throw err;
      }
    });
  }

  /**
   * Lists all known machines (`local` hub first, followed by `hc` remotes and any
   * offline machines referenced by Mission nodes). Probes online machines when `refresh` is true
   * or when no cached probe exists yet.
   */
  async listMachines(options?: { refresh?: boolean }): Promise<MachineOverview[]> {
    const refresh = options?.refresh ?? false;
    const [hcMachines, allNodes] = await Promise.all([
      this.hc.machineList().catch(() => null),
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
        control?: MachineOverview['connection_control'];
        state: 'connected' | 'connecting' | 'needs_login' | 'unreachable';
        target?: string | null;
        host?: string | null;
        hcVersion?: string | null;
        via?: boolean;
        temporary?: boolean;
        session?: string | null;
        sinceMs?: number | null;
        keepsRunningAfterLogout?: boolean | null;
        why?: string | null;
      }
    >();

    const localServerStatus = await this.hc.serverStatus().catch(() => null);

    machineMap.set('local', {
      name: 'local',
      isHub: true,
      state: 'connected',
      target: 'localhost (Hub)',
      host: localServerStatus?.core?.name ?? null,
      hcVersion: localServerStatus?.version ?? null,
      via: false,
      temporary: false,
      session: null,
      sinceMs: null,
      keepsRunningAfterLogout: null,
      why: null,
    });

    for (const m of hcMachines ?? []) {
      if (m.name === 'local') {
        machineMap.set('local', {
          name: 'local',
          isHub: true,
          state: m.state,
          target: m.target ?? 'localhost (Hub)',
          host: m.host ?? localServerStatus?.core?.name ?? null,
          hcVersion: m.version ?? localServerStatus?.version ?? null,
          via: Boolean(m.via),
          temporary: Boolean(m.temporary),
          session: m.session ?? null,
          sinceMs: m.since_ms ?? null,
          keepsRunningAfterLogout: m.keeps_running_after_logout ?? null,
          why: m.why ?? null,
        });
        continue;
      }
      machineMap.set(m.name, {
        name: m.name,
        isHub: false,
        control: sshTarget(m) ? 'enabled' : undefined,
        state: m.state,
        target: m.target ?? m.host ?? null,
        host: m.host ?? null,
        hcVersion: m.version ?? null,
        via: Boolean(m.via),
        temporary: Boolean(m.temporary),
        session: m.session ?? null,
        sinceMs: m.since_ms ?? null,
        keepsRunningAfterLogout: m.keeps_running_after_logout ?? null,
        why: m.why ?? null,
      });
    }

    for (const saved of this.store.db.select().from(dbSchema.disabledMachines).all()) {
      const confirmed = saved.confirmed && hcMachines && !machineMap.has(saved.name);
      machineMap.set(saved.name, {
        name: saved.name, target: saved.target, session: saved.session, temporary: saved.temporary,
        isHub: false, state: 'unreachable', control: confirmed ? 'disabled' : 'unconfirmed',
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
            connection_control: m.control,
            state: m.state,
            target: m.target ?? null,
            host: m.host ?? null,
            hc_version: m.hcVersion ?? null,
            via: Boolean(m.via),
            temporary: Boolean(m.temporary),
            session: m.session ?? null,
            since_ms: m.sinceMs ?? null,
            keeps_running_after_logout: m.keepsRunningAfterLogout ?? null,
            why: m.why ?? null,
            platform: probe?.platform ?? null,
            home_dir: probe?.home_dir ?? null,
            installed_harnesses: probe?.installed_harnesses ?? [],
            active_node_count: m.control === 'disabled' ? 0 : counts.active,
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
          connection_control: m.control,
          state: probe.online ? m.state : 'unreachable',
          target: m.target ?? null,
          host: m.host ?? null,
          hc_version: m.hcVersion ?? null,
          via: Boolean(m.via),
          temporary: Boolean(m.temporary),
          session: m.session ?? null,
          since_ms: m.sinceMs ?? null,
          keeps_running_after_logout: m.keepsRunningAfterLogout ?? null,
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

  async listSshHostSuggestions(): Promise<SshHostSuggestion[]> {
    const configPath = this.sshConfigPath ?? join(homedir(), '.ssh', 'config');
    if (!existsSync(configPath)) return [];
    let content = '';
    try {
      content = readFileSync(configPath, 'utf8');
    } catch {
      return [];
    }
    const hcMachines = await this.hc.machineList().catch(() => [] as HcMachine[]);
    const existingNames = new Set<string>(['local', ...hcMachines.map((m) => m.name)]);
    for (const saved of this.store.db.select().from(dbSchema.disabledMachines).all()) {
      existingNames.add(saved.name);
      existingNames.add(saved.target);
    }
    return parseSshConfigHosts(content, existingNames);
  }

  addMachine(params: HcMachineAddParams & { sync_skills?: boolean }) {
    return this.changeInventory(() => this.addMachineUnlocked(params));
  }

  private async addMachineUnlocked(
    params: HcMachineAddParams & { sync_skills?: boolean },
  ): Promise<{ machine: HcMachine; overview: MachineOverview | null; synced_skills: boolean }> {
    if (!this.hc.machineAdd) {
      throw new MachineOperationError({
        status: 501,
        kind: 'unsupported',
        message: 'Current hc client does not support adding machines',
      });
    }
    const target = params.target?.trim() || undefined;
    const via = params.via?.trim() || undefined;
    const name = params.name?.trim() || undefined;
    const session = params.session?.trim() || undefined;

    if (!target && !via) {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'Please provide an SSH target or a --via command',
      });
    }
    if (via && !name) {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'A machine name is required when using --via',
      });
    }
    if (name) {
      if (name === 'local') {
        throw new MachineOperationError({
          status: 400,
          kind: 'invalid_argument',
          message: 'Machine name "local" is reserved for the hub',
        });
      }
      if (!VALID_MACHINE_NAME_RE.test(name)) {
        throw new MachineOperationError({
          status: 400,
          kind: 'invalid_argument',
          message: `Invalid machine name "${name}". Use letters, numbers, ".", "_", or "-".`,
        });
      }
    }

    const inferredName = target?.replace(/^ssh:\/\//, '').replace(/^[^@]+@/, '').replace(/:\d+$/, '');
    for (const saved of this.store.db.select().from(dbSchema.disabledMachines).all()) {
      if (saved.name === (name || inferredName) || saved.target === target) this.requireEnabled(saved.name);
    }
    const added = await this.hc.machineAdd({
      ...(target ? { target } : {}),
      ...(via ? { via } : {}),
      ...(name ? { name } : {}),
      ...(session ? { session } : {}),
      ...(params.temporary ? { temporary: true } : {}),
      ...(params.install ? { install: true } : {}),
    });

    let syncedSkills = false;
    if (params.sync_skills !== false && added.state === 'connected') {
      try {
        await this.skillSync.syncMachine(added.name);
        syncedSkills = true;
      } catch {
        // Non-fatal: device was added successfully even if initial skill sync fails
      }
    }

    const all = await this.listMachines({ refresh: true });
    const overview = all.find((m) => m.name === added.name) ?? null;
    return { machine: added, overview, synced_skills: syncedSkills };
  }

  connectMachine(name: string) {
    return this.changeInventory(() => this.connectMachineUnlocked(name));
  }

  private async connectMachineUnlocked(
    name: string,
  ): Promise<{ machine: HcMachine; overview: MachineOverview | null }> {
    if (name === 'local') {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'Hub machine "local" is always connected',
      });
    }
    if (!this.hc.machineConnect) {
      throw new MachineOperationError({
        status: 501,
        kind: 'unsupported',
        message: 'Current hc client does not support reconnecting machines',
      });
    }
    this.requireEnabled(name);
    const connected = await this.hc.machineConnect(name);
    this.skillSync.clearCachedProbe(name);
    this.telemetry.clearCache(name);
    const all = await this.listMachines({ refresh: true });
    const overview = all.find((m) => m.name === name) ?? null;
    return { machine: connected, overview };
  }

  renameMachine(name: string, newName: string, options?: { updateReferences?: boolean }) {
    return this.changeInventory(() => this.renameMachineUnlocked(name, newName, options));
  }

  private async renameMachineUnlocked(
    name: string,
    newNameRaw: string,
    options?: { updateReferences?: boolean },
  ): Promise<{
    machine: HcMachine;
    overview: MachineOverview | null;
    updated_nodes: number;
    updated_skills: number;
  }> {
    const newName = newNameRaw.trim();
    if (name === 'local') {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'Hub machine "local" cannot be renamed',
      });
    }
    if (!newName || newName === 'local' || !VALID_MACHINE_NAME_RE.test(newName)) {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: `Invalid new machine name "${newName}"`,
      });
    }
    if (name === newName) {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'New machine name must be different from the current name',
      });
    }
    if (!this.hc.machineRename) {
      throw new MachineOperationError({
        status: 501,
        kind: 'unsupported',
        message: 'Current hc client does not support renaming machines',
      });
    }

    this.requireEnabled(name);
    this.requireEnabled(newName);
    const renamed = await this.hc.machineRename(name, newName);
    this.skillSync.renameCachedProbe(name, newName);
    this.telemetry.renameCache(name, newName);

    let updatedNodes = 0;
    let updatedSkills = 0;

    if (options?.updateReferences !== false) {
      const nodesOnMachine = this.store.db
        .select()
        .from(dbSchema.nodes)
        .all()
        .filter((n) => n.hcMachine === name);

      for (const node of nodesOnMachine) {
        try {
          this.store.updateNodeInMission(node.missionId, node.id, {
            hc: { machine: newName },
          });
          if (node.hcAddress?.startsWith(`${name}/`)) {
            const nextAddr = `${newName}/${node.hcAddress.slice(name.length + 1)}`;
            this.store.patchNodeRuntime(node.missionId, node.id, { address: nextAddr });
          }
          updatedNodes += 1;
        } catch {
          // Continue best-effort for other nodes
        }
      }

      for (const skill of this.registry.listSkills()) {
        if (Array.isArray(skill.target_machines) && skill.target_machines.includes(name)) {
          const nextTargets = Array.from(
            new Set(skill.target_machines.map((m) => (m === name ? newName : m))),
          );
          this.registry.updateSkill(skill.id, { target_machines: nextTargets });
          updatedSkills += 1;
        }
      }
    }

    const all = await this.listMachines({ refresh: true });
    const overview = all.find((m) => m.name === newName) ?? null;
    return {
      machine: renamed,
      overview,
      updated_nodes: updatedNodes,
      updated_skills: updatedSkills,
    };
  }

  updateMachineHc(name: string) {
    return this.changeInventory(() => this.updateMachineHcUnlocked(name));
  }

  private async updateMachineHcUnlocked(
    name: string,
  ): Promise<{ ok: boolean; result: unknown; overview: MachineOverview | null }> {
    if (name === 'local') {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'Hub machine "local" already runs the local hc binary',
      });
    }
    if (!this.hc.machineUpdate) {
      throw new MachineOperationError({
        status: 501,
        kind: 'unsupported',
        message: 'Current hc client does not support updating remote hc',
      });
    }
    this.requireEnabled(name);
    const result = await this.hc.machineUpdate(name);
    this.skillSync.clearCachedProbe(name);
    const all = await this.listMachines({ refresh: true });
    const overview = all.find((m) => m.name === name) ?? null;
    return { ok: true, result, overview };
  }

  removeMachine(name: string, options?: { force?: boolean }) {
    return this.changeInventory(() => this.removeMachineUnlocked(name, options));
  }

  private async removeMachineUnlocked(
    name: string,
    options?: { force?: boolean },
  ): Promise<{ removed: string; referenced_nodes: number }> {
    if (name === 'local') {
      throw new MachineOperationError({
        status: 400,
        kind: 'invalid_argument',
        message: 'Hub machine "local" cannot be removed',
      });
    }
    if (!this.hc.machineRm) {
      throw new MachineOperationError({
        status: 501,
        kind: 'unsupported',
        message: 'Current hc client does not support removing machines',
      });
    }

    const referencedNodes = this.store.db
      .select()
      .from(dbSchema.nodes)
      .all()
      .filter((n) => n.hcMachine === name);

    if (referencedNodes.length > 0 && !options?.force) {
      throw new MachineOperationError({
        status: 409,
        kind: 'machine_in_use',
        message: `Machine "${name}" is still referenced by ${referencedNodes.length} Mission node(s). Pass force=true to forget it anyway.`,
        details: {
          referenced_nodes: referencedNodes.length,
          nodes: referencedNodes.map((n) => ({ mission_id: n.missionId, node_id: n.id })),
        },
      });
    }

    const saved = this.savedMachine(name);
    const current = (await this.hc.machineList()).find((m) => m.name === name);
    if (saved && current && current.target !== saved.target) {
      throw new MachineOperationError({ status: 409, kind: 'machine_changed', message: '设备地址已变更。' });
    }
    const res = saved && !current ? { removed: name } : await this.hc.machineRm(name);
    const target = saved?.target ?? sshTarget(current);
    if (target) await this.stopTransports?.(name, target);
    if (saved) this.forgetSavedMachine(name);
    this.skillSync.clearCachedProbe(name);
    this.telemetry.clearCache(name);
    return { removed: res.removed, referenced_nodes: referencedNodes.length };
  }

  async getMachineTelemetry(
    name: string,
    options?: { refresh?: boolean; processLimit?: number },
  ): Promise<MachineTelemetry> {
    this.requireEnabled(name);
    return this.telemetry.collect(name, options);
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
