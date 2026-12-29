import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { homedir, platform as osPlatform, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { type HcClient, HcRpcError } from '@muho/hc-client';
import {
  HARNESS_CLIENT_IDS,
  HARNESS_DESCRIPTORS,
  type HarnessClient,
  type HarnessSkillLinkState,
  type HarnessTarget,
  type MachineSkillStatus,
  type MachineSkillSyncState,
  type ManagedSkill,
} from '@muho/shared';
import { buildSkillMetaJson, type SkillRegistry, skillAppliesToMachine } from './skill-registry.ts';

export const HARNESS_SKILL_ROOTS: ReadonlyArray<{
  harness: HarnessTarget;
  detectDir: string | null;
  detectDirs: readonly string[];
  skillsRelDir: string;
}> = [
  { harness: 'agents', detectDir: null, detectDirs: [], skillsRelDir: '.agents/skills' },
  ...HARNESS_CLIENT_IDS.flatMap((id) => {
    const desc = HARNESS_DESCRIPTORS[id];
    const detectDirs = [desc.detectDir, ...(desc.altDetectDirs ?? [])];
    return desc.skillsRelDir
      ? [
          {
            harness: id as HarnessTarget,
            detectDir: desc.detectDir,
            detectDirs,
            skillsRelDir: desc.skillsRelDir,
          },
        ]
      : [];
  }),
];

const HARNESS_DETECT_DIRS: ReadonlyArray<{
  client: HarnessClient;
  detectDir: string;
  detectDirs: readonly string[];
}> = HARNESS_CLIENT_IDS.map((id) => ({
  client: id,
  detectDir: HARNESS_DESCRIPTORS[id].detectDir,
  detectDirs: [HARNESS_DESCRIPTORS[id].detectDir, ...(HARNESS_DESCRIPTORS[id].altDetectDirs ?? [])],
}));

const MAX_SINGLE_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MiB per chunk (safe inside 16 MiB hc frame cap)

export interface MachineProbeSnapshot {
  machine: string;
  online: boolean;
  home_dir: string | null;
  platform: string | null;
  installed_harnesses: HarnessClient[];
  skill_states: MachineSkillSyncState[];
  probed_at: string;
  error?: string;
}

export interface SyncMachineOptions {
  skillIds?: string[];
  removeSkillIds?: string[];
  force?: boolean;
  ensureClients?: HarnessClient[];
}

export interface SyncMachineResult extends MachineProbeSnapshot {
  transferred_skills: string[];
  skipped_skills: string[];
  removed_skills: string[];
}

function isLegacySingleFileMuhoDir(dirPath: string): boolean {
  try {
    const entries = readdirSync(dirPath).filter((e) => e !== '.DS_Store');
    return entries.length === 1 && entries[0] === 'SKILL.md';
  } catch {
    return false;
  }
}

function resolveSymlinkTargetPath(linkPath: string): string | null {
  try {
    const raw = readlinkSync(linkPath);
    return isAbsolute(raw) ? resolve(raw) : resolve(dirname(linkPath), raw);
  } catch {
    return null;
  }
}

function pointsInsideSkillsRoot(linkPath: string, skillsRoot: string): boolean {
  const target = resolveSymlinkTargetPath(linkPath);
  if (!target) return false;
  const normalizedRoot = resolve(skillsRoot);
  if (target === normalizedRoot || target.startsWith(`${normalizedRoot}${sep}`)) {
    return true;
  }
  try {
    const realRoot = realpathSync(normalizedRoot);
    const realTarget = realpathSync(target);
    return realTarget === realRoot || realTarget.startsWith(`${realRoot}${sep}`);
  } catch {
    return false;
  }
}

function createSkillTarGz(skillDir: string): Uint8Array {
  const tmpDir = mkdtempSync(join(tmpdir(), 'muho-skill-tar-'));
  const tarPath = join(tmpDir, 'bundle.tar.gz');
  try {
    execFileSync(
      'tar',
      [
        '-czf',
        tarPath,
        '--exclude=.git',
        '--exclude=.DS_Store',
        '--exclude=._*',
        '--exclude=.muho-meta.json',
        '-C',
        skillDir,
        '.',
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
        env: {
          ...process.env,
          COPYFILE_DISABLE: '1',
        },
      },
    );
    return new Uint8Array(readFileSync(tarPath));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function buildRemoteProbeScript(): string {
  return [
    'import json, os, platform, sys',
    'spec = json.loads(sys.argv[1])',
    'home = os.path.expanduser("~")',
    'skills_root = os.path.join(home, ".muho", "skills")',
    'detect_map = spec.get("detect_map") or []',
    'def any_detect_exists(det):',
    '  if det is None: return True',
    '  if isinstance(det, list): return any(os.path.exists(os.path.join(home, d)) for d in det)',
    '  return os.path.exists(os.path.join(home, det))',
    'installed = [c for c, rel in detect_map if any_detect_exists(rel)]',
    'harness_roots = spec.get("harness_roots") or []',
    'remote_meta = {}',
    'if os.path.isdir(skills_root):',
    '  for name in os.listdir(skills_root):',
    '    meta_p = os.path.join(skills_root, name, ".muho-meta.json")',
    '    if os.path.isfile(meta_p):',
    '      try:',
    '        remote_meta[name] = json.load(open(meta_p, "r", encoding="utf-8"))',
    '      except Exception:',
    '        pass',
    'active_roots = []',
    'for h, det, rel in harness_roots:',
    '  if any_detect_exists(det):',
    '    active_roots.append((h, os.path.join(home, rel)))',
    'def check_link(target, expected):',
    '  if not os.path.lexists(target):',
    '    return ("missing", None)',
    '  if os.path.islink(target):',
    '    raw = os.readlink(target)',
    '    resolved = raw if os.path.isabs(raw) else os.path.normpath(os.path.join(os.path.dirname(target), raw))',
    '    if os.path.normpath(resolved) == os.path.normpath(expected) or (os.path.exists(target) and os.path.exists(expected) and os.path.realpath(target) == os.path.realpath(expected)):',
    '      return ("synced", None)',
    '    if os.path.normpath(resolved).startswith(os.path.normpath(skills_root) + os.sep):',
    '      return ("outdated", f"points to {resolved}")',
    '    return ("local_unmanaged", f"external symlink -> {raw}")',
    '  return ("local_unmanaged", "existing unmanaged directory")',
    'skill_links = {}',
    'for sid in spec.get("skill_ids", []):',
    '  expected = os.path.join(skills_root, sid)',
    '  items = []',
    '  for h, root_dir in active_roots:',
    '    tpath = os.path.join(root_dir, sid)',
    '    st, detail = check_link(tpath, expected)',
    '    entry = {"harness": h, "target_path": tpath, "status": st}',
    '    if detail: entry["detail"] = detail',
    '    items.append(entry)',
    '  skill_links[sid] = items',
    'print(json.dumps({',
    '  "home_dir": home,',
    '  "platform": platform.system().lower(),',
    '  "installed_harnesses": installed,',
    '  "remote_meta": remote_meta,',
    '  "skill_links": skill_links,',
    '}))',
  ].join('\n');
}

function buildRemoteExtractScript(): string {
  return [
    'import json, os, shutil, sys, tarfile, uuid',
    'skill_id, tar_path, meta_json = sys.argv[1], sys.argv[2], sys.argv[3]',
    'part_count = int(sys.argv[4]) if len(sys.argv) > 4 else 0',
    'home = os.path.expanduser("~")',
    'skills_root = os.path.join(home, ".muho", "skills")',
    'os.makedirs(skills_root, exist_ok=True)',
    'if part_count > 0:',
    '  with open(tar_path, "wb") as out:',
    '    for i in range(part_count):',
    '      pp = f"{tar_path}.part{i}"',
    '      with open(pp, "rb") as pf:',
    '        shutil.copyfileobj(pf, out)',
    '      os.unlink(pp)',
    'staging = os.path.join(skills_root, f".staging-{skill_id}-{uuid.uuid4().hex[:8]}")',
    'backup = os.path.join(skills_root, f".backup-{skill_id}-{uuid.uuid4().hex[:8]}")',
    'dest = os.path.join(skills_root, skill_id)',
    'os.makedirs(staging, exist_ok=True)',
    'staging_real = os.path.realpath(staging)',
    'try:',
    '  with tarfile.open(tar_path, "r:gz") as tf:',
    '    for m in tf.getmembers():',
    '      raw_name = m.name',
    '      if os.path.isabs(raw_name):',
    '        raise RuntimeError(f"Unsafe tar path: {raw_name}")',
    '      name = raw_name',
    '      while name.startswith("./"):',
    '        name = name[2:]',
    '      if not name or name == ".": continue',
    '      parts = [p for p in name.split("/") if p]',
    '      if ".." in parts:',
    '        raise RuntimeError(f"Unsafe tar path: {raw_name}")',
    '      if any(p.startswith("._") or p == ".DS_Store" for p in parts):',
    '        continue',
    '      target_path = os.path.realpath(os.path.join(staging_real, name))',
    '      if target_path != staging_real and not target_path.startswith(staging_real + os.sep):',
    '        raise RuntimeError(f"Tar path escapes root: {m.name}")',
    '      if m.issym() or m.islnk():',
    '        raise RuntimeError(f"Symlink entries rejected in bundle: {m.name}")',
    '      if m.isdir():',
    '        os.makedirs(target_path, exist_ok=True)',
    '      elif m.isfile():',
    '        os.makedirs(os.path.dirname(target_path), exist_ok=True)',
    '        src = tf.extractfile(m)',
    '        if src is not None:',
    '          with open(target_path, "wb") as dst:',
    '            shutil.copyfileobj(src, dst)',
    '          if m.mode & 0o111:',
    '            os.chmod(target_path, 0o755)',
    '  with open(os.path.join(staging, ".muho-meta.json"), "w", encoding="utf-8") as mf:',
    '    mf.write(meta_json)',
    '  if os.path.lexists(dest):',
    '    os.rename(dest, backup)',
    '  os.rename(staging, dest)',
    '  if os.path.lexists(backup):',
    '    shutil.rmtree(backup, ignore_errors=True)',
    'except Exception:',
    '  if not os.path.lexists(dest) and os.path.lexists(backup):',
    '    os.rename(backup, dest)',
    '  shutil.rmtree(staging, ignore_errors=True)',
    '  raise',
    'finally:',
    '  if os.path.exists(tar_path):',
    '    os.unlink(tar_path)',
    'print(json.dumps({"ok": True, "dest": dest}))',
  ].join('\n');
}

function buildRemoteLinkScript(): string {
  return [
    'import json, os, shutil, sys',
    'spec = json.loads(sys.argv[1])',
    'home = os.path.expanduser("~")',
    'skills_root = os.path.join(home, ".muho", "skills")',
    'skills_root_norm = os.path.normpath(skills_root)',
    'os.makedirs(skills_root, exist_ok=True)',
    'ensure_clients = set(spec.get("ensure_clients") or [])',
    'force = bool(spec.get("force", False))',
    'enabled_ids = list(spec.get("enabled_ids") or [])',
    'remove_ids = list(spec.get("remove_ids") or [])',
    'harness_roots = spec.get("harness_roots") or []',
    'def any_detect_exists(det):',
    '  if det is None: return True',
    '  if isinstance(det, list): return any(os.path.exists(os.path.join(home, d)) for d in det)',
    '  return os.path.exists(os.path.join(home, det))',
    'active_roots = []',
    'for h, det, rel in harness_roots:',
    '  if det is None or h in ensure_clients or any_detect_exists(det):',
    '    rdir = os.path.join(home, rel)',
    '    os.makedirs(rdir, exist_ok=True)',
    '    active_roots.append((h, rdir, os.path.realpath(rdir)))',
    'def is_managed_symlink(path, sid):',
    '  if not os.path.islink(path): return False',
    '  raw = os.readlink(path)',
    '  res = raw if os.path.isabs(raw) else os.path.normpath(os.path.join(os.path.dirname(path), raw))',
    '  expected = os.path.normpath(os.path.join(skills_root_norm, sid))',
    '  return os.path.normpath(res) == expected or os.path.normpath(res).startswith(skills_root_norm + os.sep)',
    'def is_legacy_muho_dir(path, sid):',
    '  if sid != "muho" or not os.path.isdir(path) or os.path.islink(path): return False',
    '  entries = [e for e in os.listdir(path) if e != ".DS_Store"]',
    '  return entries == ["SKILL.md"]',
    'for sid in remove_ids:',
    '  seen = set()',
    '  for _h, _rdir, real_dir in active_roots:',
    '    if real_dir in seen: continue',
    '    seen.add(real_dir)',
    '    tp = os.path.join(real_dir, sid)',
    '    if is_managed_symlink(tp, sid):',
    '      os.unlink(tp)',
    '  cache_dir = os.path.join(skills_root, sid)',
    '  if os.path.isdir(cache_dir) and not os.path.islink(cache_dir):',
    '    shutil.rmtree(cache_dir, ignore_errors=True)',
    'results = {}',
    'for sid in enabled_ids:',
    '  src = os.path.join(skills_root, sid)',
    '  if not os.path.isdir(src):',
    '    results[sid] = [{"harness": h, "target_path": os.path.join(rdir, sid), "status": "missing"} for h, rdir, _ in active_roots]',
    '    continue',
    '  real_outcomes = {}',
    '  items = []',
    '  for h, rdir, real_dir in active_roots:',
    '    tp = os.path.join(real_dir, sid)',
    '    if real_dir in real_outcomes:',
    '      st, detail = real_outcomes[real_dir]',
    '    else:',
    '      st, detail = "synced", None',
    '      if os.path.lexists(tp):',
    '        if is_managed_symlink(tp, sid):',
    '          raw = os.readlink(tp)',
    '          res = raw if os.path.isabs(raw) else os.path.normpath(os.path.join(os.path.dirname(tp), raw))',
    '          if os.path.normpath(res) != os.path.normpath(src):',
    '            os.unlink(tp)',
    '            os.symlink(src, tp)',
    '        elif is_legacy_muho_dir(tp, sid) or force:',
    '          if os.path.islink(tp) or os.path.isfile(tp):',
    '            os.unlink(tp)',
    '          else:',
    '            shutil.rmtree(tp)',
    '          os.symlink(src, tp)',
    '        else:',
    '          st, detail = "local_unmanaged", "existing unmanaged directory preserved"',
    '      else:',
    '        os.symlink(src, tp)',
    '      real_outcomes[real_dir] = (st, detail)',
    '    entry = {"harness": h, "target_path": os.path.join(rdir, sid), "status": st}',
    '    if detail: entry["detail"] = detail',
    '    items.append(entry)',
    '  results[sid] = items',
    'print(json.dumps({"ok": True, "skill_links": results}))',
  ].join('\n');
}

function summarizeHarnessStates(
  skill: ManagedSkill,
  machine: string,
  remoteHash: string | null,
  harnesses: HarnessSkillLinkState[],
  syncedAt: string | null,
): MachineSkillSyncState {
  if (!skillAppliesToMachine(skill, machine)) {
    return {
      machine,
      skill_id: skill.id,
      status: 'disabled',
      remote_tree_hash: remoteHash,
      expected_tree_hash: skill.tree_hash,
      harnesses,
      synced_at: syncedAt,
    };
  }

  const hashMatches = remoteHash === skill.tree_hash;
  let status: MachineSkillStatus;
  if (!remoteHash) {
    status = 'missing';
  } else if (!hashMatches) {
    status = 'outdated';
  } else if (harnesses.some((h) => h.status === 'error')) {
    status = 'error';
  } else if (harnesses.some((h) => h.status === 'local_unmanaged')) {
    status = 'conflict';
  } else if (harnesses.some((h) => h.status === 'missing' || h.status === 'outdated')) {
    status = 'outdated';
  } else {
    status = 'synced';
  }

  return {
    machine,
    skill_id: skill.id,
    status,
    remote_tree_hash: remoteHash,
    expected_tree_hash: skill.tree_hash,
    harnesses,
    synced_at: syncedAt,
  };
}

/**
 * Two-stage cross-machine global skill synchronization service (ADR-0009):
 * - Stage 1: Hub `$MUHO_HOME/skills/<id>` -> remote `<machine>:~/.muho/skills/<id>` (tar.gz delta via `hc`)
 * - Stage 2: Device `~/.muho/skills/<id>` -> installed Harness skill dirs via `realpath`-deduped symlinks
 */
export class SkillSyncService {
  readonly registry: SkillRegistry;
  readonly hc: HcClient;
  private readonly explicitLocalHomeDir?: string;
  private readonly probeCache = new Map<string, MachineProbeSnapshot>();

  constructor(options: {
    registry: SkillRegistry;
    hc: HcClient;
    /** Optional override for local machine `$HOME` (used in unit tests to isolate from real `~/`). */
    localHomeDir?: string;
  }) {
    this.registry = options.registry;
    this.hc = options.hc;
    this.explicitLocalHomeDir = options.localHomeDir ? resolve(options.localHomeDir) : undefined;
  }

  private get effectiveLocalHomeDir(): string | null {
    if (this.explicitLocalHomeDir) return this.explicitLocalHomeDir;
    const defaultMuhoHome = resolve(join(homedir(), '.muho'));
    if (this.registry.muhoHome !== defaultMuhoHome) {
      // Test or isolated custom MUHO_HOME without explicit localHomeDir: avoid mutating real `~/`
      return null;
    }
    return homedir();
  }

  getCachedProbe(machine: string): MachineProbeSnapshot | null {
    return this.probeCache.get(machine) ?? null;
  }

  clearCachedProbe(machine: string): void {
    this.probeCache.delete(machine);
  }

  renameCachedProbe(oldName: string, newName: string): void {
    const existing = this.probeCache.get(oldName);
    if (!existing) return;
    this.probeCache.delete(oldName);
    this.probeCache.set(newName, {
      ...existing,
      machine: newName,
      skill_states: existing.skill_states.map((st) => ({ ...st, machine: newName })),
    });
  }

  /** Probes a machine (local or remote) for installed harnesses and current skill sync states. */
  async probeMachine(machine: string): Promise<MachineProbeSnapshot> {
    const snap =
      machine === 'local' ? this.probeLocalMachine() : await this.probeRemoteMachine(machine);
    this.probeCache.set(machine, snap);
    return snap;
  }

  /** Synchronizes enabled global skills (and cleans up disabled/removed skills) on one machine. */
  async syncMachine(machine: string, options: SyncMachineOptions = {}): Promise<SyncMachineResult> {
    const res =
      machine === 'local'
        ? this.syncLocalMachine(options)
        : await this.syncRemoteMachine(machine, options);
    this.probeCache.set(machine, res);
    return res;
  }

  /** Syncs across `local` plus all connected `hc` machines. */
  async syncAllOnlineMachines(
    options: SyncMachineOptions = {},
  ): Promise<Record<string, SyncMachineResult>> {
    const machines = await this.hc.machineList().catch(() => []);
    const targetNames = new Set<string>(['local']);
    for (const m of machines) {
      if (m.state === 'connected') {
        targetNames.add(m.name);
      }
    }

    const out: Record<string, SyncMachineResult> = {};
    for (const name of targetNames) {
      out[name] = await this.syncMachine(name, options);
    }
    return out;
  }

  private detectLocalHarnesses(home: string): HarnessClient[] {
    const found: HarnessClient[] = [];
    for (const entry of HARNESS_DETECT_DIRS) {
      if (entry.detectDirs.some((rel) => existsSync(join(home, rel)))) {
        found.push(entry.client);
      }
    }
    return found;
  }

  private probeLocalMachine(): MachineProbeSnapshot {
    const now = new Date().toISOString();
    const skills = this.registry.listSkills();
    const home = this.effectiveLocalHomeDir;

    if (!home) {
      const synthetic: MachineSkillSyncState[] = skills.map((skill) => ({
        machine: 'local',
        skill_id: skill.id,
        status: skillAppliesToMachine(skill, 'local') ? 'synced' : 'disabled',
        remote_tree_hash: skill.tree_hash,
        expected_tree_hash: skill.tree_hash,
        harnesses: [],
        synced_at: now,
      }));
      return {
        machine: 'local',
        online: true,
        home_dir: homedir(),
        platform: osPlatform(),
        installed_harnesses: this.detectLocalHarnesses(homedir()),
        skill_states: synthetic,
        probed_at: now,
      };
    }

    const installed = this.detectLocalHarnesses(home);
    const activeRoots = HARNESS_SKILL_ROOTS.filter(
      (r) => r.detectDir === null || r.detectDirs.some((rel) => existsSync(join(home, rel))),
    );

    const skillStates: MachineSkillSyncState[] = skills.map((skill) => {
      const canonicalSrc = this.registry.skillDir(skill.id);
      const harnesses: HarnessSkillLinkState[] = activeRoots.map((root) => {
        const targetDir = join(home, root.skillsRelDir);
        const targetPath = join(targetDir, skill.id);
        if (!existsSync(targetDir)) {
          return { harness: root.harness, target_path: targetPath, status: 'missing' };
        }
        let targetExists = false;
        let isSym = false;
        try {
          const lst = lstatSync(targetPath);
          targetExists = true;
          isSym = lst.isSymbolicLink();
        } catch {
          targetExists = false;
        }
        if (!targetExists) {
          return { harness: root.harness, target_path: targetPath, status: 'missing' };
        }
        if (isSym) {
          const resolved = resolveSymlinkTargetPath(targetPath);
          if (resolved === resolve(canonicalSrc)) {
            return { harness: root.harness, target_path: targetPath, status: 'synced' };
          }
          if (pointsInsideSkillsRoot(targetPath, this.registry.skillsDir)) {
            return {
              harness: root.harness,
              target_path: targetPath,
              status: 'outdated',
              detail: `points to ${resolved}`,
            };
          }
          return {
            harness: root.harness,
            target_path: targetPath,
            status: 'local_unmanaged',
            detail: `external symlink -> ${resolved ?? 'unknown'}`,
          };
        }
        return {
          harness: root.harness,
          target_path: targetPath,
          status: 'local_unmanaged',
          detail: 'existing unmanaged directory preserved',
        };
      });

      return summarizeHarnessStates(skill, 'local', skill.tree_hash, harnesses, now);
    });

    return {
      machine: 'local',
      online: true,
      home_dir: home,
      platform: osPlatform(),
      installed_harnesses: installed,
      skill_states: skillStates,
      probed_at: now,
    };
  }

  private syncLocalMachine(options: SyncMachineOptions): SyncMachineResult {
    const now = new Date().toISOString();
    const skills = this.registry.listSkills();
    const home = this.effectiveLocalHomeDir;

    if (!home) {
      const snap = this.probeLocalMachine();
      return {
        ...snap,
        transferred_skills: [],
        skipped_skills: skills.map((s) => s.id),
        removed_skills: [],
      };
    }

    const ensureClients = new Set(options.ensureClients ?? []);
    const activeRoots = HARNESS_SKILL_ROOTS.filter(
      (r) =>
        r.detectDir === null ||
        ensureClients.has(r.harness as HarnessClient) ||
        r.detectDirs.some((rel) => existsSync(join(home, rel))),
    ).map((r) => {
      const absDir = join(home, r.skillsRelDir);
      mkdirSync(absDir, { recursive: true });
      return {
        ...r,
        absDir,
        realDir: realpathSync(absDir),
      };
    });

    const filterIds = options.skillIds ? new Set(options.skillIds) : null;
    const removeIds = new Set<string>(options.removeSkillIds ?? []);
    for (const skill of skills) {
      if (!skillAppliesToMachine(skill, 'local')) {
        removeIds.add(skill.id);
      }
    }

    // Safely remove only symlinks pointing into `$MUHO_HOME/skills/`
    const removedSkills: string[] = [];
    for (const sid of removeIds) {
      const seenReal = new Set<string>();
      let removedAny = false;
      for (const root of activeRoots) {
        if (seenReal.has(root.realDir)) continue;
        seenReal.add(root.realDir);
        const tp = join(root.realDir, sid);
        try {
          const lst = lstatSync(tp);
          if (lst.isSymbolicLink() && pointsInsideSkillsRoot(tp, this.registry.skillsDir)) {
            unlinkSync(tp);
            removedAny = true;
          }
        } catch {
          // Not present
        }
      }
      if (removedAny) removedSkills.push(sid);
    }

    const transferredSkills: string[] = [];
    const skippedSkills: string[] = [];
    const skillStates: MachineSkillSyncState[] = [];

    for (const skill of skills) {
      if (!skillAppliesToMachine(skill, 'local')) {
        skillStates.push(summarizeHarnessStates(skill, 'local', skill.tree_hash, [], now));
        continue;
      }

      if (filterIds && !filterIds.has(skill.id)) {
        const cached = this.probeCache
          .get('local')
          ?.skill_states.find((s) => s.skill_id === skill.id);
        if (cached) {
          skillStates.push(cached);
          skippedSkills.push(skill.id);
          continue;
        }
      }

      const canonicalSrc = resolve(this.registry.skillDir(skill.id));
      const realOutcomes = new Map<
        string,
        { status: HarnessSkillLinkState['status']; detail?: string }
      >();
      const harnesses: HarnessSkillLinkState[] = [];
      let changedAny = false;

      for (const root of activeRoots) {
        const tp = join(root.realDir, skill.id);
        let outcome = realOutcomes.get(root.realDir);
        if (!outcome) {
          let exists = false;
          let isSym = false;
          try {
            const lst = lstatSync(tp);
            exists = true;
            isSym = lst.isSymbolicLink();
          } catch {
            exists = false;
          }

          if (!exists) {
            symlinkSync(canonicalSrc, tp, process.platform === 'win32' ? 'junction' : 'dir');
            changedAny = true;
            outcome = { status: 'synced' };
          } else if (isSym && pointsInsideSkillsRoot(tp, this.registry.skillsDir)) {
            const target = resolveSymlinkTargetPath(tp);
            if (target !== canonicalSrc) {
              unlinkSync(tp);
              symlinkSync(canonicalSrc, tp, process.platform === 'win32' ? 'junction' : 'dir');
              changedAny = true;
            }
            outcome = { status: 'synced' };
          } else if (
            (skill.id === 'muho' && !isSym && isLegacySingleFileMuhoDir(tp)) ||
            options.force
          ) {
            rmSync(tp, { recursive: true, force: true });
            symlinkSync(canonicalSrc, tp, process.platform === 'win32' ? 'junction' : 'dir');
            changedAny = true;
            outcome = { status: 'synced' };
          } else {
            outcome = {
              status: 'local_unmanaged',
              detail: isSym
                ? `external symlink preserved`
                : 'existing unmanaged directory preserved',
            };
          }
          realOutcomes.set(root.realDir, outcome);
        }

        harnesses.push({
          harness: root.harness,
          target_path: join(root.absDir, skill.id),
          status: outcome.status,
          ...(outcome.detail ? { detail: outcome.detail } : {}),
        });
      }

      if (changedAny) transferredSkills.push(skill.id);
      else skippedSkills.push(skill.id);

      skillStates.push(summarizeHarnessStates(skill, 'local', skill.tree_hash, harnesses, now));
    }

    return {
      machine: 'local',
      online: true,
      home_dir: home,
      platform: osPlatform(),
      installed_harnesses: this.detectLocalHarnesses(home),
      skill_states: skillStates,
      probed_at: now,
      transferred_skills: transferredSkills,
      skipped_skills: skippedSkills,
      removed_skills: removedSkills,
    };
  }

  private async probeRemoteMachine(machine: string): Promise<MachineProbeSnapshot> {
    const now = new Date().toISOString();
    const skills = this.registry.listSkills();
    try {
      const spec = JSON.stringify({
        skill_ids: skills.map((s) => s.id),
        detect_map: HARNESS_DETECT_DIRS.map((d) => [d.client, d.detectDirs]),
        harness_roots: HARNESS_SKILL_ROOTS.map((r) => [
          r.harness,
          r.detectDir === null ? null : r.detectDirs,
          r.skillsRelDir,
        ]),
      });
      const res = await this.hc.machineExec({
        on: machine,
        argv: ['python3', '-c', buildRemoteProbeScript(), spec],
        timeout: 15,
      });
      if (res.code !== 0) {
        const stderr = Buffer.from(res.stderr, 'base64').toString('utf8').trim();
        throw new Error(stderr || `Probe exited with code ${res.code}`);
      }
      const stdout = Buffer.from(res.stdout, 'base64').toString('utf8').trim();
      if (!stdout) {
        return {
          machine,
          online: true,
          home_dir: null,
          platform: null,
          installed_harnesses: [],
          skill_states: skills.map((s) => summarizeHarnessStates(s, machine, null, [], null)),
          probed_at: now,
        };
      }
      const parsed = JSON.parse(stdout) as {
        home_dir?: string;
        platform?: string;
        installed_harnesses?: HarnessClient[];
        remote_meta?: Record<string, { tree_hash?: string; updated_at?: string }>;
        skill_links?: Record<string, HarnessSkillLinkState[]>;
      };

      const skillStates: MachineSkillSyncState[] = skills.map((skill) => {
        const meta = parsed.remote_meta?.[skill.id];
        const links = parsed.skill_links?.[skill.id] ?? [];
        return summarizeHarnessStates(
          skill,
          machine,
          meta?.tree_hash ?? null,
          links,
          meta?.updated_at ?? null,
        );
      });

      return {
        machine,
        online: true,
        home_dir: parsed.home_dir ?? null,
        platform: parsed.platform ?? null,
        installed_harnesses: parsed.installed_harnesses ?? [],
        skill_states: skillStates,
        probed_at: now,
      };
    } catch (err) {
      const isOffline =
        err instanceof HcRpcError && (err.kind === 'unavailable' || err.kind === 'machine_unknown');
      const message = err instanceof Error ? err.message : String(err);
      return {
        machine,
        online: !isOffline,
        home_dir: null,
        platform: null,
        installed_harnesses: [],
        skill_states: skills.map((skill) => ({
          machine,
          skill_id: skill.id,
          status: isOffline ? 'offline' : 'error',
          remote_tree_hash: null,
          expected_tree_hash: skill.tree_hash,
          harnesses: [],
          synced_at: null,
          error: message,
        })),
        probed_at: now,
        error: message,
      };
    }
  }

  private async syncRemoteMachine(
    machine: string,
    options: SyncMachineOptions,
  ): Promise<SyncMachineResult> {
    const now = new Date().toISOString();
    const skills = this.registry.listSkills();
    const probe = await this.probeRemoteMachine(machine);
    if (!probe.online || probe.error) {
      return {
        ...probe,
        transferred_skills: [],
        skipped_skills: [],
        removed_skills: [],
      };
    }

    const filterIds = options.skillIds ? new Set(options.skillIds) : null;
    const enabledSkills = skills.filter((s) => skillAppliesToMachine(s, machine));
    const removeIds = new Set<string>(options.removeSkillIds ?? []);
    for (const s of skills) {
      if (!skillAppliesToMachine(s, machine)) removeIds.add(s.id);
    }

    const transferredSkills: string[] = [];
    const skippedSkills: string[] = [];

    // Stage 1: Delta tar.gz push for skills whose remote tree_hash differs
    for (const skill of enabledSkills) {
      if (filterIds && !filterIds.has(skill.id)) {
        skippedSkills.push(skill.id);
        continue;
      }
      const existingState = probe.skill_states.find((st) => st.skill_id === skill.id);
      if (existingState?.remote_tree_hash === skill.tree_hash) {
        skippedSkills.push(skill.id);
        continue;
      }

      const tarBytes = createSkillTarGz(this.registry.skillDir(skill.id));
      const tmpRemoteTar = probe.home_dir
        ? `${probe.home_dir}/.muho/.tmp/${skill.id}-${randomBytes(4).toString('hex')}.tar.gz`
        : `.muho/.tmp/${skill.id}-${randomBytes(4).toString('hex')}.tar.gz`;

      let partCount = 0;
      if (tarBytes.length <= MAX_SINGLE_UPLOAD_BYTES) {
        await this.hc.fileWrite({
          on: machine,
          path: tmpRemoteTar,
          data: tarBytes,
        });
      } else {
        for (let offset = 0; offset < tarBytes.length; offset += MAX_SINGLE_UPLOAD_BYTES) {
          const chunk = tarBytes.subarray(offset, offset + MAX_SINGLE_UPLOAD_BYTES);
          await this.hc.fileWrite({
            on: machine,
            path: `${tmpRemoteTar}.part${partCount}`,
            data: chunk,
          });
          partCount += 1;
        }
      }

      const metaJson = buildSkillMetaJson(skill);
      const extractRes = await this.hc.machineExec({
        on: machine,
        argv: [
          'python3',
          '-c',
          buildRemoteExtractScript(),
          skill.id,
          tmpRemoteTar,
          metaJson,
          String(partCount),
        ],
        timeout: 60,
      });
      if (extractRes.code !== 0) {
        const stderr = Buffer.from(extractRes.stderr, 'base64').toString('utf8').trim();
        throw new Error(`Failed extracting skill "${skill.id}" on ${machine}: ${stderr}`);
      }
      transferredSkills.push(skill.id);
    }

    // Stage 2: Reconcile Harness symlinks & clean up removed/disabled skills
    const linkSpec = JSON.stringify({
      enabled_ids: enabledSkills.map((s) => s.id),
      remove_ids: Array.from(removeIds),
      force: Boolean(options.force),
      ensure_clients: options.ensureClients ?? [],
      harness_roots: HARNESS_SKILL_ROOTS.map((r) => [
        r.harness,
        r.detectDir === null ? null : r.detectDirs,
        r.skillsRelDir,
      ]),
    });
    const linkRes = await this.hc.machineExec({
      on: machine,
      argv: ['python3', '-c', buildRemoteLinkScript(), linkSpec],
      timeout: 30,
    });

    if (linkRes.code !== 0) {
      const stderr = Buffer.from(linkRes.stderr, 'base64').toString('utf8').trim();
      throw new Error(`Failed linking skills on ${machine}: ${stderr}`);
    }

    const linkOut = Buffer.from(linkRes.stdout, 'base64').toString('utf8').trim();
    let skillLinks: Record<string, HarnessSkillLinkState[]> = {};
    if (linkOut) {
      try {
        const parsed = JSON.parse(linkOut) as {
          skill_links?: Record<string, HarnessSkillLinkState[]>;
        };
        skillLinks = parsed.skill_links ?? {};
      } catch {
        // Fallback below
      }
    }

    const finalStates: MachineSkillSyncState[] = skills.map((skill) => {
      const enabled = skillAppliesToMachine(skill, machine);
      const wasSkipped = skippedSkills.includes(skill.id);
      const prev = probe.skill_states.find((st) => st.skill_id === skill.id);
      const remoteHash = enabled
        ? transferredSkills.includes(skill.id)
          ? skill.tree_hash
          : (prev?.remote_tree_hash ?? null)
        : null;
      const harnesses = skillLinks[skill.id] ?? prev?.harnesses ?? [];
      return summarizeHarnessStates(
        skill,
        machine,
        remoteHash,
        harnesses,
        wasSkipped ? (prev?.synced_at ?? null) : now,
      );
    });

    return {
      machine,
      online: true,
      home_dir: probe.home_dir,
      platform: probe.platform,
      installed_harnesses: probe.installed_harnesses,
      skill_states: finalStates,
      probed_at: now,
      transferred_skills: transferredSkills,
      skipped_skills: skippedSkills,
      removed_skills: Array.from(removeIds),
    };
  }
}
