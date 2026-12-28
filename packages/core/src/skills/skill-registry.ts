import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  type GitInspectedSkill,
  HARNESS_CLIENT_IDS,
  HARNESS_DESCRIPTORS,
  type LocalSkillCandidate,
  type ManagedSkill,
  SkillIdSchema,
  type SkillRegistryFile,
  SkillRegistryFileSchema,
} from '@muho/shared';
import { parse, stringify } from 'yaml';
import {
  GLOBAL_MUHO_ADOPT_REFERENCE_MD,
  GLOBAL_MUHO_MULTI_SERVER_REFERENCE_MD,
  GLOBAL_MUHO_SKILL_MD,
  writeAtomicFile,
} from '../storage/mission-store.ts';

export const MAX_SKILL_BYTES = 50 * 1024 * 1024; // 50 MiB safety cap per skill
const SKIP_ENTRY_NAMES = new Set(['.git', '.DS_Store', '.muho-meta.json', 'node_modules']);
const GIT_SCAN_SKIP_DIRS = new Set([
  '.git',
  '.github',
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  '__pycache__',
  '.venv',
]);

export const LOCAL_CANDIDATE_SKILL_DIRS: readonly string[] = Array.from(
  new Set([
    '.agents/skills',
    '.gemini/skills',
    ...HARNESS_CLIENT_IDS.flatMap((id) => {
      const rel = HARNESS_DESCRIPTORS[id].skillsRelDir;
      return rel ? [rel] : [];
    }),
  ]),
);

export interface SkillDirStats {
  fileCount: number;
  totalBytes: number;
  treeHash: string;
  files: Array<{ relPath: string; size: number }>;
}

export interface GitInspectResult {
  repo_url: string;
  ref: string;
  commit: string;
  skills: GitInspectedSkill[];
}

export interface ImportGitSkillInput {
  repoUrl: string;
  subpath?: string;
  ref?: string;
  id?: string;
  overwrite?: boolean;
}

export interface ImportLocalSkillInput {
  sourcePath: string;
  id?: string;
  overwrite?: boolean;
}

export interface CreateManualSkillInput {
  id: string;
  name?: string;
  description?: string;
  content: string;
}

export interface UpdateSkillPatch {
  enabled?: boolean;
  target_machines?: 'all' | string[];
  content?: string;
  name?: string;
  description?: string;
}

export function validateSkillId(raw: string): string {
  const trimmed = raw.trim();
  const parsed = SkillIdSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new Error(`Invalid skill ID "${raw}": must match /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/`);
  }
  return parsed.data;
}

export function slugifySkillId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 64);
  return cleaned || `skill-${randomBytes(3).toString('hex')}`;
}

export function normalizeGitUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Git repository URL is required');
  }
  if (trimmed.startsWith('-') || /[\s\r\n\0]/.test(trimmed)) {
    throw new Error(`Unsafe git repository URL: "${raw}"`);
  }
  // Shorthand owner/repo -> https://github.com/owner/repo.git
  if (/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return `https://github.com/${trimmed}.git`;
  }
  if (
    trimmed.startsWith('git@') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('file://')
  ) {
    return trimmed;
  }
  throw new Error(
    `Unsupported git URL "${raw}". Use git@github.com:owner/repo.git, https://..., or owner/repo.`,
  );
}

export function parseSkillFrontmatter(md: string): { name?: string; description?: string } {
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  let fmName: string | undefined;
  let fmDesc: string | undefined;
  if (match) {
    try {
      const parsed = parse(match[1]) as Record<string, unknown> | null;
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          fmName = parsed.name.trim();
        }
        if (typeof parsed.description === 'string' && parsed.description.trim()) {
          fmDesc = parsed.description.trim().replace(/\s+/g, ' ');
        }
      }
    } catch {
      // Fallback to heading extraction
    }
  }

  if (!fmName) {
    const h1 = md.match(/^#\s+(.+)$/m);
    if (h1?.[1]?.trim()) fmName = h1[1].trim();
  }
  if (!fmDesc) {
    const body = match ? md.slice(match[0].length) : md;
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('>') && !l.startsWith('```'));
    if (lines[0]) fmDesc = lines[0].slice(0, 280);
  }

  return { name: fmName, description: fmDesc };
}

function assertInsideRoot(rootReal: string, targetReal: string, label: string): void {
  if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}${sep}`)) {
    throw new Error(`Path escapes ${label} root: ${targetReal}`);
  }
}

/**
 * Computes deterministic directory content hash (`tree_hash`), file count, and total size.
 * Rejects symlinks escaping `dirPath` and enforces `MAX_SKILL_BYTES`.
 */
export function computeSkillDirStats(
  dirPath: string,
  options?: { maxBytes?: number },
): SkillDirStats {
  const maxBytes = options?.maxBytes ?? MAX_SKILL_BYTES;
  const rootReal = realpathSync(dirPath);
  const files: Array<{ relPath: string; absPath: string; size: number }> = [];
  let totalBytes = 0;

  const walk = (curDir: string) => {
    const entries = readdirSync(curDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (SKIP_ENTRY_NAMES.has(entry.name)) continue;
      const fullPath = join(curDir, entry.name);
      const lst = lstatSync(fullPath);

      if (lst.isSymbolicLink()) {
        const resolvedTarget = realpathSync(fullPath);
        assertInsideRoot(rootReal, resolvedTarget, 'skill');
        const targetStat = statSync(resolvedTarget);
        if (targetStat.isDirectory()) {
          walk(fullPath);
        } else if (targetStat.isFile()) {
          totalBytes += targetStat.size;
          if (totalBytes > maxBytes) {
            throw new Error(
              `Skill directory exceeds maximum size limit (${Math.round(maxBytes / 1024 / 1024)} MB)`,
            );
          }
          const relPath = relative(rootReal, fullPath).split(sep).join('/');
          files.push({ relPath, absPath: fullPath, size: targetStat.size });
        }
        continue;
      }

      if (lst.isDirectory()) {
        walk(fullPath);
      } else if (lst.isFile()) {
        totalBytes += lst.size;
        if (totalBytes > maxBytes) {
          throw new Error(
            `Skill directory exceeds maximum size limit (${Math.round(maxBytes / 1024 / 1024)} MB)`,
          );
        }
        const relPath = relative(rootReal, fullPath).split(sep).join('/');
        files.push({ relPath, absPath: fullPath, size: lst.size });
      }
    }
  };

  walk(rootReal);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const hash = createHash('sha256');
  for (const f of files) {
    hash.update(f.relPath);
    hash.update('\0');
    hash.update(readFileSync(f.absPath));
    hash.update('\0');
  }

  return {
    fileCount: files.length,
    totalBytes,
    treeHash: hash.digest('hex'),
    files: files.map((f) => ({ relPath: f.relPath, size: f.size })),
  };
}

function copyCleanSkillDir(srcDir: string, destDir: string): void {
  const srcReal = realpathSync(srcDir);
  mkdirSync(destDir, { recursive: true });

  const walk = (curSrc: string, curDest: string) => {
    const entries = readdirSync(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_ENTRY_NAMES.has(entry.name)) continue;
      const from = join(curSrc, entry.name);
      const to = join(curDest, entry.name);
      const lst = lstatSync(from);

      if (lst.isSymbolicLink()) {
        const resolved = realpathSync(from);
        assertInsideRoot(srcReal, resolved, 'skill source');
        const st = statSync(resolved);
        if (st.isDirectory()) {
          mkdirSync(to, { recursive: true });
          walk(resolved, to);
        } else if (st.isFile()) {
          cpSync(resolved, to);
        }
        continue;
      }

      if (lst.isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(from, to);
      } else if (lst.isFile()) {
        cpSync(from, to);
      }
    }
  };

  walk(srcReal, destDir);
}

function discoverSkillDirsInRepo(repoRoot: string, maxDepth = 4): string[] {
  const found: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (existsSync(join(dir, 'SKILL.md'))) {
      const rel = relative(repoRoot, dir).split(sep).join('/');
      found.push(rel || '.');
      return;
    }
    if (depth >= maxDepth) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (GIT_SCAN_SKIP_DIRS.has(entry.name)) continue;
      // Allow `.agents` and `.claude` hidden directories, skip other dotfiles
      if (entry.name.startsWith('.') && entry.name !== '.agents' && entry.name !== '.claude') {
        continue;
      }
      walk(join(dir, entry.name), depth + 1);
    }
  };

  walk(repoRoot, 0);
  return found.sort();
}

function runGit(args: string[], options?: { cwd?: string; timeoutMs?: number }): string {
  const out = execFileSync('git', args, {
    cwd: options?.cwd,
    timeout: options?.timeoutMs ?? 60_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return out.trim();
}

/**
 * Manages the hub's curated global skill library (`$MUHO_HOME/skills/` + `registry.yaml`)
 * per ADR-0009. Never mutates or replaces user local skill directories on import.
 */
export class SkillRegistry {
  readonly muhoHome: string;
  readonly skillsDir: string;
  readonly registryPath: string;

  constructor(options: { muhoHome: string }) {
    this.muhoHome = resolve(options.muhoHome);
    this.skillsDir = join(this.muhoHome, 'skills');
    this.registryPath = join(this.skillsDir, 'registry.yaml');
    mkdirSync(this.skillsDir, { recursive: true });
    this.ensureBuiltinSkill();
  }

  skillDir(id: string): string {
    const valid = validateSkillId(id);
    return join(this.skillsDir, valid);
  }

  skillMdPath(id: string): string {
    return join(this.skillDir(id), 'SKILL.md');
  }

  private readRegistryRaw(): SkillRegistryFile {
    if (!existsSync(this.registryPath)) {
      return { version: 1, skills: [] };
    }
    try {
      const parsed = parse(readFileSync(this.registryPath, 'utf8'));
      return SkillRegistryFileSchema.parse(parsed ?? { version: 1, skills: [] });
    } catch {
      return { version: 1, skills: [] };
    }
  }

  private writeRegistry(file: SkillRegistryFile): void {
    const normalized = SkillRegistryFileSchema.parse(file);
    // Keep built-in `muho` pinned first, rest sorted by id
    normalized.skills.sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
    const text = stringify(normalized, { lineWidth: 120 });
    writeAtomicFile(this.registryPath, text);
  }

  /** Ensures built-in `muho` skill exists on disk and stays synced in `registry.yaml`. */
  ensureBuiltinSkill(): ManagedSkill {
    const muhoDir = join(this.skillsDir, 'muho');
    const muhoMdPath = join(muhoDir, 'SKILL.md');
    if (!existsSync(muhoMdPath)) {
      writeAtomicFile(muhoMdPath, GLOBAL_MUHO_SKILL_MD);
    }
    const adoptRefPath = join(muhoDir, 'references', 'adopt-herdr-tabs.md');
    if (!existsSync(adoptRefPath)) {
      writeAtomicFile(adoptRefPath, GLOBAL_MUHO_ADOPT_REFERENCE_MD);
    }
    const multiServerRefPath = join(muhoDir, 'references', 'multi-server.md');
    if (!existsSync(multiServerRefPath)) {
      writeAtomicFile(multiServerRefPath, GLOBAL_MUHO_MULTI_SERVER_REFERENCE_MD);
    }

    const md = readFileSync(muhoMdPath, 'utf8');
    const fm = parseSkillFrontmatter(md);
    const stats = computeSkillDirStats(muhoDir);
    const reg = this.readRegistryRaw();
    const existing = reg.skills.find((s) => s.id === 'muho');

    const builtinEntry: ManagedSkill = {
      id: 'muho',
      name: fm.name ?? 'muho',
      description:
        fm.description ??
        'Cross-machine multi-agent coordination protocol using the unified muho CLI.',
      builtin: true,
      enabled: existing?.enabled ?? true,
      source: { type: 'builtin' },
      file_count: stats.fileCount,
      total_bytes: stats.totalBytes,
      tree_hash: stats.treeHash,
      target_machines: existing?.target_machines ?? 'all',
      updated_at:
        existing && existing.tree_hash === stats.treeHash
          ? existing.updated_at
          : new Date().toISOString(),
    };

    const needsWrite =
      !existing ||
      existing.tree_hash !== builtinEntry.tree_hash ||
      existing.name !== builtinEntry.name ||
      existing.description !== builtinEntry.description ||
      existing.file_count !== builtinEntry.file_count ||
      existing.total_bytes !== builtinEntry.total_bytes ||
      !existsSync(this.registryPath);

    if (needsWrite) {
      reg.skills = [builtinEntry, ...reg.skills.filter((s) => s.id !== 'muho')];
      this.writeRegistry(reg);
    }
    return builtinEntry;
  }

  listSkills(): ManagedSkill[] {
    this.ensureBuiltinSkill();
    const reg = this.readRegistryRaw();
    let dirty = false;
    const validSkills: ManagedSkill[] = [];

    for (const entry of reg.skills) {
      const dir = join(this.skillsDir, entry.id);
      if (!existsSync(dir)) {
        if (entry.builtin) {
          validSkills.push(this.ensureBuiltinSkill());
        } else {
          dirty = true;
        }
        continue;
      }
      // Refresh hash/size lazily if files changed externally on hub
      try {
        const stats = computeSkillDirStats(dir);
        if (
          stats.treeHash !== entry.tree_hash ||
          stats.fileCount !== entry.file_count ||
          stats.totalBytes !== entry.total_bytes
        ) {
          const mdPath = join(dir, 'SKILL.md');
          const fm = existsSync(mdPath) ? parseSkillFrontmatter(readFileSync(mdPath, 'utf8')) : {};
          validSkills.push({
            ...entry,
            name: fm.name ?? entry.name,
            description: fm.description ?? entry.description,
            file_count: stats.fileCount,
            total_bytes: stats.totalBytes,
            tree_hash: stats.treeHash,
            updated_at: new Date().toISOString(),
          });
          dirty = true;
        } else {
          validSkills.push(entry);
        }
      } catch {
        validSkills.push(entry);
      }
    }

    if (dirty) {
      this.writeRegistry({ version: 1, skills: validSkills });
    }
    return validSkills;
  }

  getSkill(id: string): ManagedSkill | null {
    const valid = validateSkillId(id);
    return this.listSkills().find((s) => s.id === valid) ?? null;
  }

  readSkillMd(id: string): string {
    const mdPath = this.skillMdPath(id);
    if (!existsSync(mdPath)) {
      throw new Error(`SKILL.md not found for skill "${id}"`);
    }
    return readFileSync(mdPath, 'utf8');
  }

  listSkillFiles(id: string): Array<{ relPath: string; size: number }> {
    const dir = this.skillDir(id);
    if (!existsSync(dir)) {
      throw new Error(`Skill "${id}" not found`);
    }
    return computeSkillDirStats(dir).files;
  }

  /**
   * Shallow-clones a Git repository into a temporary folder on the hub and discovers
   * all `SKILL.md` directories without modifying `$MUHO_HOME/skills/`.
   */
  inspectGitRepo(repoUrl: string, ref?: string): GitInspectResult {
    const normalized = normalizeGitUrl(repoUrl);
    if (ref && (ref.startsWith('-') || /[\s\r\n\0]/.test(ref))) {
      throw new Error(`Unsafe git ref: "${ref}"`);
    }

    const tmpRoot = mkdtempSync(join(tmpdir(), 'muho-skill-inspect-'));
    try {
      const cloneArgs = ['clone', '--depth', '1'];
      if (ref?.trim()) cloneArgs.push('--branch', ref.trim());
      cloneArgs.push('--', normalized, tmpRoot);
      runGit(cloneArgs);

      const commit = runGit(['rev-parse', 'HEAD'], { cwd: tmpRoot });
      let branch = ref?.trim() || 'HEAD';
      try {
        const resolvedRef = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: tmpRoot });
        if (resolvedRef && resolvedRef !== 'HEAD') branch = resolvedRef;
      } catch {
        // Detached HEAD is fine
      }

      const existingIds = new Set(this.listSkills().map((s) => s.id));
      const subpaths = discoverSkillDirsInRepo(tmpRoot);
      const repoBaseName = basename(normalized.replace(/\.git$/, ''));

      const skills: GitInspectedSkill[] = [];
      for (const subpath of subpaths) {
        const skillRoot = subpath === '.' ? tmpRoot : join(tmpRoot, subpath);
        const md = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8');
        const fm = parseSkillFrontmatter(md);
        const rawSlug = fm.name ?? (subpath === '.' ? repoBaseName : basename(subpath));
        const id = slugifySkillId(rawSlug);
        const stats = computeSkillDirStats(skillRoot);
        skills.push({
          id,
          name: fm.name ?? id,
          description: fm.description ?? '',
          subpath,
          file_count: stats.fileCount,
          total_bytes: stats.totalBytes,
          already_managed: existingIds.has(id),
        });
      }

      return {
        repo_url: normalized,
        ref: branch,
        commit,
        skills,
      };
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  /**
   * Imports a skill from a Git repository into `$MUHO_HOME/skills/<id>/` (strips `.git/`).
   */
  importFromGit(input: ImportGitSkillInput): ManagedSkill {
    const normalized = normalizeGitUrl(input.repoUrl);
    if (input.ref && (input.ref.startsWith('-') || /[\s\r\n\0]/.test(input.ref))) {
      throw new Error(`Unsafe git ref: "${input.ref}"`);
    }

    const tmpRoot = mkdtempSync(join(tmpdir(), 'muho-skill-git-'));
    try {
      const cloneArgs = ['clone', '--depth', '1'];
      if (input.ref?.trim()) cloneArgs.push('--branch', input.ref.trim());
      cloneArgs.push('--', normalized, tmpRoot);
      runGit(cloneArgs);

      const commit = runGit(['rev-parse', 'HEAD'], { cwd: tmpRoot });
      let branch = input.ref?.trim() || 'HEAD';
      try {
        const resolvedRef = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: tmpRoot });
        if (resolvedRef && resolvedRef !== 'HEAD') branch = resolvedRef;
      } catch {
        // Keep ref
      }

      let subpath = input.subpath?.trim();
      if (!subpath) {
        const discovered = discoverSkillDirsInRepo(tmpRoot);
        if (discovered.length === 0) {
          throw new Error('No SKILL.md found in repository');
        }
        if (discovered.length > 1) {
          throw new Error(
            `Repository contains multiple skills (${discovered.join(', ')}). Specify --subpath to pick one.`,
          );
        }
        subpath = discovered[0];
      }

      const repoReal = realpathSync(tmpRoot);
      const sourceDir = subpath === '.' ? repoReal : resolve(repoReal, subpath);
      if (!existsSync(sourceDir)) {
        throw new Error(`Subpath "${subpath}" not found in repository`);
      }
      const sourceReal = realpathSync(sourceDir);
      assertInsideRoot(repoReal, sourceReal, 'git repository');

      const mdPath = join(sourceReal, 'SKILL.md');
      if (!existsSync(mdPath)) {
        throw new Error(`SKILL.md not found under "${subpath}"`);
      }

      const md = readFileSync(mdPath, 'utf8');
      const fm = parseSkillFrontmatter(md);
      const repoBaseName = basename(normalized.replace(/\.git$/, ''));
      const desiredId = input.id
        ? validateSkillId(input.id)
        : slugifySkillId(fm.name ?? (subpath === '.' ? repoBaseName : basename(subpath)));

      if (desiredId === 'muho') {
        throw new Error('Cannot overwrite built-in "muho" skill via Git import');
      }

      const reg = this.readRegistryRaw();
      const existing = reg.skills.find((s) => s.id === desiredId);
      if (existing && !input.overwrite) {
        throw new Error(
          `Skill "${desiredId}" already exists. Pass overwrite=true or choose another name.`,
        );
      }

      // Validate size & symlinks before copying
      computeSkillDirStats(sourceReal);
      this.stageAndInstallDir(desiredId, sourceReal);
      const installedStats = computeSkillDirStats(this.skillDir(desiredId));

      const skill: ManagedSkill = {
        id: desiredId,
        name: fm.name ?? desiredId,
        description: fm.description ?? '',
        builtin: false,
        enabled: existing?.enabled ?? true,
        source: {
          type: 'git',
          repo_url: normalized,
          subpath,
          ref: branch,
          commit,
        },
        file_count: installedStats.fileCount,
        total_bytes: installedStats.totalBytes,
        tree_hash: installedStats.treeHash,
        target_machines: existing?.target_machines ?? 'all',
        updated_at: new Date().toISOString(),
      };

      reg.skills = [...reg.skills.filter((s) => s.id !== desiredId), skill];
      this.writeRegistry(reg);
      return skill;
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  /** Re-fetches an upstream Git-sourced skill while preserving enabled/target_machines. */
  updateGitSkill(id: string): ManagedSkill {
    const existing = this.getSkill(id);
    if (!existing) {
      throw new Error(`Skill "${id}" not found`);
    }
    if (existing.source.type !== 'git' || !existing.source.repo_url) {
      throw new Error(`Skill "${id}" is not sourced from a Git repository`);
    }
    return this.importFromGit({
      repoUrl: existing.source.repo_url,
      subpath: existing.source.subpath,
      ref: existing.source.ref === 'HEAD' ? undefined : existing.source.ref,
      id: existing.id,
      overwrite: true,
    });
  }

  /**
   * Scans local harness skill directories for unmanaged skill candidates that the user
   * can selectively copy into `$MUHO_HOME/skills/`. Deduplicates symlinked parent dirs.
   */
  scanLocalCandidates(options?: { homeDir?: string; extraDirs?: string[] }): LocalSkillCandidate[] {
    const home = resolve(options?.homeDir ?? homedir());
    const managedRootReal = existsSync(this.skillsDir)
      ? realpathSync(this.skillsDir)
      : this.skillsDir;
    const existingIds = new Set(this.listSkills().map((s) => s.id));

    const searchDirs: Array<{ label: string; absPath: string }> = [
      ...LOCAL_CANDIDATE_SKILL_DIRS.map((rel) => ({ label: `~/${rel}`, absPath: join(home, rel) })),
      ...(options?.extraDirs ?? []).map((p) => ({ label: p, absPath: resolve(p) })),
    ];

    const seenRealParents = new Set<string>();
    const seenRealSkills = new Set<string>();
    const candidates: LocalSkillCandidate[] = [];

    for (const dirEntry of searchDirs) {
      if (!existsSync(dirEntry.absPath)) continue;
      let parentReal: string;
      try {
        parentReal = realpathSync(dirEntry.absPath);
      } catch {
        continue;
      }
      if (seenRealParents.has(parentReal)) continue;
      seenRealParents.add(parentReal);

      let children: Dirent[];
      try {
        children = readdirSync(parentReal, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const child of children) {
        if (child.name.startsWith('.')) continue;
        const childPath = join(parentReal, child.name);
        let childReal: string;
        try {
          childReal = realpathSync(childPath);
          if (!statSync(childReal).isDirectory()) continue;
        } catch {
          continue;
        }
        // Skip symlinks that already point into Muho's own hub store
        if (childReal === managedRootReal || childReal.startsWith(`${managedRootReal}${sep}`)) {
          continue;
        }
        if (seenRealSkills.has(childReal)) continue;

        const mdPath = join(childReal, 'SKILL.md');
        if (!existsSync(mdPath)) continue;
        seenRealSkills.add(childReal);

        try {
          const md = readFileSync(mdPath, 'utf8');
          const fm = parseSkillFrontmatter(md);
          const id = slugifySkillId(fm.name ?? child.name);
          const stats = computeSkillDirStats(childReal);
          candidates.push({
            id,
            name: fm.name ?? child.name,
            description: fm.description ?? '',
            path: childReal,
            source_dir: dirEntry.label,
            file_count: stats.fileCount,
            total_bytes: stats.totalBytes,
            already_managed: existingIds.has(id),
          });
        } catch {
          // Skip oversized or unreadable candidate
        }
      }
    }

    return candidates.sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * Pure-copy local import per ADR-0009: copies the user's selected directory into
   * `$MUHO_HOME/skills/<id>/` without ever modifying or symlinking the original directory.
   */
  importFromLocalCopy(input: ImportLocalSkillInput): ManagedSkill {
    const expanded = input.sourcePath.trim().replace(/^~(?=\/|$)/, homedir());
    const resolvedSrc = resolve(expanded);
    if (!existsSync(resolvedSrc)) {
      throw new Error(`Local skill path not found: "${input.sourcePath}"`);
    }
    const srcReal = realpathSync(resolvedSrc);
    if (!statSync(srcReal).isDirectory()) {
      throw new Error(`Local skill path is not a directory: "${input.sourcePath}"`);
    }
    const mdPath = join(srcReal, 'SKILL.md');
    if (!existsSync(mdPath)) {
      throw new Error(`No SKILL.md found in "${input.sourcePath}"`);
    }

    const md = readFileSync(mdPath, 'utf8');
    const fm = parseSkillFrontmatter(md);
    const desiredId = input.id
      ? validateSkillId(input.id)
      : slugifySkillId(fm.name ?? basename(srcReal));

    if (desiredId === 'muho') {
      throw new Error('Cannot overwrite built-in "muho" skill via local import');
    }

    const reg = this.readRegistryRaw();
    const existing = reg.skills.find((s) => s.id === desiredId);
    if (existing && !input.overwrite) {
      throw new Error(
        `Skill "${desiredId}" already exists. Pass overwrite=true or choose another name.`,
      );
    }

    // Validate before copying
    computeSkillDirStats(srcReal);
    this.stageAndInstallDir(desiredId, srcReal);
    const installedStats = computeSkillDirStats(this.skillDir(desiredId));

    const skill: ManagedSkill = {
      id: desiredId,
      name: fm.name ?? desiredId,
      description: fm.description ?? '',
      builtin: false,
      enabled: existing?.enabled ?? true,
      source: {
        type: 'local_copy',
        local_origin: srcReal,
      },
      file_count: installedStats.fileCount,
      total_bytes: installedStats.totalBytes,
      tree_hash: installedStats.treeHash,
      target_machines: existing?.target_machines ?? 'all',
      updated_at: new Date().toISOString(),
    };

    reg.skills = [...reg.skills.filter((s) => s.id !== desiredId), skill];
    this.writeRegistry(reg);
    return skill;
  }

  /** Creates a new blank/manual skill directly under `$MUHO_HOME/skills/<id>/SKILL.md`. */
  createManualSkill(input: CreateManualSkillInput): ManagedSkill {
    const id = validateSkillId(input.id);
    if (id === 'muho') {
      throw new Error('Skill ID "muho" is reserved for the built-in Muho skill');
    }
    const reg = this.readRegistryRaw();
    if (reg.skills.some((s) => s.id === id)) {
      throw new Error(`Skill "${id}" already exists`);
    }

    let content = input.content;
    if (!content.trimStart().startsWith('---')) {
      const fmName = input.name?.trim() || id;
      const fmDesc = input.description?.trim() || '';
      const header = [
        '---',
        `name: ${fmName}`,
        ...(fmDesc ? [`description: ${JSON.stringify(fmDesc)}`] : []),
        '---',
        '',
      ].join('\n');
      content = `${header}${content}`;
    }

    if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) {
      throw new Error(
        `Skill content exceeds maximum size limit (${Math.round(MAX_SKILL_BYTES / 1024 / 1024)} MB)`,
      );
    }

    const targetDir = this.skillDir(id);
    mkdirSync(targetDir, { recursive: true });
    writeAtomicFile(join(targetDir, 'SKILL.md'), content);
    const fm = parseSkillFrontmatter(content);
    const stats = computeSkillDirStats(targetDir);

    const skill: ManagedSkill = {
      id,
      name: input.name?.trim() || fm.name || id,
      description: input.description?.trim() || fm.description || '',
      builtin: false,
      enabled: true,
      source: { type: 'manual' },
      file_count: stats.fileCount,
      total_bytes: stats.totalBytes,
      tree_hash: stats.treeHash,
      target_machines: 'all',
      updated_at: new Date().toISOString(),
    };

    reg.skills = [...reg.skills, skill];
    this.writeRegistry(reg);
    return skill;
  }

  /** Updates enabled toggle, target_machines, or `SKILL.md` content for a managed skill. */
  updateSkill(id: string, patch: UpdateSkillPatch): ManagedSkill {
    const valid = validateSkillId(id);
    this.ensureBuiltinSkill();
    const reg = this.readRegistryRaw();
    const existing = reg.skills.find((s) => s.id === valid);
    if (!existing) {
      throw new Error(`Skill "${valid}" not found`);
    }

    let nextName = patch.name?.trim() || existing.name;
    let nextDesc =
      patch.description !== undefined ? patch.description.trim() : existing.description;

    if (typeof patch.content === 'string') {
      writeAtomicFile(this.skillMdPath(valid), patch.content);
      const fm = parseSkillFrontmatter(patch.content);
      if (!patch.name && fm.name) nextName = fm.name;
      if (patch.description === undefined && fm.description) nextDesc = fm.description;
    }

    const stats = computeSkillDirStats(this.skillDir(valid));
    const updated: ManagedSkill = {
      ...existing,
      name: nextName,
      description: nextDesc,
      enabled:
        patch.enabled !== undefined ? (existing.builtin ? true : patch.enabled) : existing.enabled,
      target_machines:
        patch.target_machines !== undefined
          ? existing.builtin
            ? 'all'
            : patch.target_machines
          : existing.target_machines,
      file_count: stats.fileCount,
      total_bytes: stats.totalBytes,
      tree_hash: stats.treeHash,
      updated_at: new Date().toISOString(),
    };

    reg.skills = [...reg.skills.filter((s) => s.id !== valid), updated];
    this.writeRegistry(reg);
    return updated;
  }

  /** Deletes a non-builtin skill from `$MUHO_HOME/skills/` and `registry.yaml`. */
  deleteSkill(id: string): ManagedSkill {
    const valid = validateSkillId(id);
    const reg = this.readRegistryRaw();
    const existing = reg.skills.find((s) => s.id === valid);
    if (!existing) {
      throw new Error(`Skill "${valid}" not found`);
    }
    if (existing.builtin) {
      throw new Error('Built-in "muho" skill cannot be deleted');
    }

    rmSync(this.skillDir(valid), { recursive: true, force: true });
    reg.skills = reg.skills.filter((s) => s.id !== valid);
    this.writeRegistry(reg);
    return existing;
  }

  /** Atomically replaces `$MUHO_HOME/skills/<id>` from a verified source directory. */
  private stageAndInstallDir(id: string, sourceReal: string): void {
    const dest = this.skillDir(id);
    const staging = join(this.skillsDir, `.staging-${id}-${randomBytes(4).toString('hex')}`);
    const backup = join(this.skillsDir, `.backup-${id}-${randomBytes(4).toString('hex')}`);
    mkdirSync(dirname(dest), { recursive: true });

    try {
      copyCleanSkillDir(sourceReal, staging);
      if (existsSync(dest)) {
        renameSync(dest, backup);
      }
      renameSync(staging, dest);
      if (existsSync(backup)) {
        rmSync(backup, { recursive: true, force: true });
      }
    } catch (err) {
      if (!existsSync(dest) && existsSync(backup)) {
        renameSync(backup, dest);
      }
      rmSync(staging, { recursive: true, force: true });
      throw err;
    }
  }
}

/** Helper to check if a skill applies to a given machine name. */
export function skillAppliesToMachine(skill: ManagedSkill, machine: string): boolean {
  if (!skill.enabled) return false;
  if (skill.target_machines === 'all') return true;
  return skill.target_machines.includes(machine);
}

/** Small utility to create a `.muho-meta.json` content string for remote caches. */
export function buildSkillMetaJson(skill: ManagedSkill): string {
  return `${JSON.stringify(
    {
      id: skill.id,
      tree_hash: skill.tree_hash,
      file_count: skill.file_count,
      total_bytes: skill.total_bytes,
      updated_at: skill.updated_at,
    },
    null,
    2,
  )}\n`;
}

/** Writes a temporary `.muho-meta.json` if needed. */
export function writeSkillMetaFile(dirPath: string, skill: ManagedSkill): void {
  writeFileSync(join(dirPath, '.muho-meta.json'), buildSkillMetaJson(skill), 'utf8');
}
