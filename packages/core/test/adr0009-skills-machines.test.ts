import { afterEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type HcExecParams, type HcExecResult, MockHcClient } from '@muho/hc-client';
import { computeSkillDirStats, MuhoDaemon, SkillRegistry, SkillSyncService } from '../src/index.ts';

const cleanupDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeGitSkillRepo(): string {
  const repoDir = makeTmp('muho-fake-git-skill-');
  mkdirSync(join(repoDir, 'ci'), { recursive: true });
  mkdirSync(join(repoDir, 'skills', 'diagram-design', 'assets'), { recursive: true });
  mkdirSync(join(repoDir, 'skills', 'diagram-design', 'references'), { recursive: true });
  mkdirSync(join(repoDir, 'skills', 'diagram-design', 'scripts'), { recursive: true });

  writeFileSync(join(repoDir, 'README.md'), '# Repo root readme\n');
  writeFileSync(join(repoDir, 'ci', 'lint.sh'), '#!/bin/sh\necho ok\n');
  writeFileSync(
    join(repoDir, 'skills', 'diagram-design', 'SKILL.md'),
    [
      '---',
      'name: diagram-design',
      'description: Create branded architecture and flowchart diagrams as HTML/SVG.',
      '---',
      '',
      '# Diagram Design',
      'Initial v1 instructions.',
    ].join('\n'),
  );
  writeFileSync(
    join(repoDir, 'skills', 'diagram-design', 'assets', 'example.html'),
    '<html><body><svg></svg></body></html>\n',
  );
  writeFileSync(
    join(repoDir, 'skills', 'diagram-design', 'references', 'style.md'),
    '# Style guide\n',
  );
  writeFileSync(join(repoDir, 'skills', 'diagram-design', 'scripts', 'render.py'), 'print("ok")\n');
  // Include real dotfiles & dotdirs to verify Stage 1 tar extraction preserves leading dots cleanly
  mkdirSync(join(repoDir, 'skills', 'diagram-design', '.sub'), { recursive: true });
  writeFileSync(join(repoDir, 'skills', 'diagram-design', '.gitignore'), '*.tmp\n');
  writeFileSync(join(repoDir, 'skills', 'diagram-design', '.sub', 'cfg.txt'), 'ok=1\n');

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, env: gitEnv, stdio: 'pipe' });
  execFileSync('git', ['add', '.'], { cwd: repoDir, env: gitEnv, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init v1'], { cwd: repoDir, env: gitEnv, stdio: 'pipe' });
  return repoDir;
}

/**
 * Wires MockHcClient to execute real python3 scripts against an isolated simulated remote `$HOME`,
 * exercising the exact Stage 1 (tar.gz upload + atomic extract) & Stage 2 (symlink) pipeline.
 */
function attachSimulatedRemoteHome(hc: MockHcClient, remoteName: string, remoteHome: string) {
  let fileWriteCount = 0;

  const origFileWrite = hc.fileWrite.bind(hc);
  hc.fileWrite = async (params) => {
    if (params.on === remoteName) {
      fileWriteCount += 1;
      const absPath = params.path.startsWith('/') ? params.path : join(remoteHome, params.path);
      mkdirSync(dirname(absPath), { recursive: true });
      const buf =
        params.data instanceof Uint8Array
          ? Buffer.from(params.data)
          : params.encoding === 'base64'
            ? Buffer.from(params.data, 'base64')
            : Buffer.from(params.data, 'utf8');
      writeFileSync(absPath, buf);
      return { bytes: buf.length, path: absPath };
    }
    return origFileWrite(params);
  };

  hc.execHandler = (params: HcExecParams): HcExecResult => {
    if (params.on !== remoteName || !params.argv?.length) {
      return {
        code: 0,
        signal: null,
        stdout: '',
        stderr: '',
        truncated: false,
        timed_out: false,
        ms: 1,
      };
    }
    try {
      const stdout = execFileSync(params.argv[0], params.argv.slice(1), {
        env: { ...process.env, HOME: remoteHome },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return {
        code: 0,
        signal: null,
        stdout: Buffer.from(stdout).toString('base64'),
        stderr: '',
        truncated: false,
        timed_out: false,
        ms: 5,
      };
    } catch (err: unknown) {
      const e = err as { status?: number; stdout?: Buffer; stderr?: Buffer };
      return {
        code: e.status ?? 1,
        signal: null,
        stdout: e.stdout ? Buffer.from(e.stdout).toString('base64') : '',
        stderr: e.stderr ? Buffer.from(e.stderr).toString('base64') : '',
        truncated: false,
        timed_out: false,
        ms: 5,
      };
    }
  };

  return { getFileWriteCount: () => fileWriteCount };
}

describe('ADR-0009: SkillRegistry, Two-Stage SkillSyncService & MachineService', () => {
  it('inspects & imports nested Git skill repos without copying repo boilerplate, and updates cleanly', () => {
    const muhoHome = makeTmp('muho-home-git-');
    const repoDir = createFakeGitSkillRepo();
    const repoUrl = `file://${repoDir}`;
    const registry = new SkillRegistry({ muhoHome });

    // Builtin muho is always registered and protected from deletion
    expect(registry.listSkills().map((s) => s.id)).toEqual(['muho']);
    expect(() => registry.deleteSkill('muho')).toThrow(/cannot be deleted/i);

    // Inspect discovers skills/diagram-design
    const inspected = registry.inspectGitRepo(repoUrl);
    expect(inspected.skills).toHaveLength(1);
    expect(inspected.skills[0].id).toBe('diagram-design');
    expect(inspected.skills[0].subpath).toBe('skills/diagram-design');
    expect(inspected.skills[0].file_count).toBe(6);
    expect(inspected.skills[0].already_managed).toBe(false);

    // Import extracts ONLY skills/diagram-design (no ci/, no root README.md, no .git)
    const imported = registry.importFromGit({ repoUrl });
    expect(imported.id).toBe('diagram-design');
    expect(imported.source.type).toBe('git');
    expect(imported.source.subpath).toBe('skills/diagram-design');
    expect(imported.file_count).toBe(6);
    expect(existsSync(join(muhoHome, 'skills', 'diagram-design', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(muhoHome, 'skills', 'diagram-design', 'assets', 'example.html'))).toBe(
      true,
    );
    expect(existsSync(join(muhoHome, 'skills', 'diagram-design', 'ci'))).toBe(false);
    expect(existsSync(join(muhoHome, 'skills', 'diagram-design', '.git'))).toBe(false);

    const oldHash = imported.tree_hash;

    // Push a new commit upstream and run updateGitSkill
    writeFileSync(
      join(repoDir, 'skills', 'diagram-design', 'SKILL.md'),
      [
        '---',
        'name: diagram-design',
        'description: Updated v2 diagram skill.',
        '---',
        '',
        '# Diagram Design v2',
      ].join('\n'),
    );
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    execFileSync('git', ['add', '.'], { cwd: repoDir, env: gitEnv, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'update v2'], {
      cwd: repoDir,
      env: gitEnv,
      stdio: 'pipe',
    });

    const updated = registry.updateGitSkill('diagram-design');
    expect(updated.tree_hash).not.toBe(oldHash);
    expect(updated.description).toBe('Updated v2 diagram skill.');
    expect(updated.source.commit).not.toBe(imported.source.commit);
  });

  it('pure-copies local skills without replacing or mutating the user original directory, and deduplicates symlinked skill roots', () => {
    const muhoHome = makeTmp('muho-home-local-');
    const localHome = makeTmp('muho-user-home-');

    // Simulate user setup: ~/.agents/skills -> ~/skills AND ~/.claude/skills -> ~/skills
    const sharedUserSkills = join(localHome, 'skills');
    mkdirSync(join(sharedUserSkills, 'my-core-skill'), { recursive: true });
    writeFileSync(
      join(sharedUserSkills, 'my-core-skill', 'SKILL.md'),
      '---\nname: my-core-skill\ndescription: Core local skill\n---\n# Core\n',
    );
    mkdirSync(join(localHome, '.agents'), { recursive: true });
    mkdirSync(join(localHome, '.claude'), { recursive: true });
    mkdirSync(join(localHome, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(localHome, '.kimi-code'), { recursive: true });
    symlinkSync(sharedUserSkills, join(localHome, '.agents', 'skills'), 'dir');
    symlinkSync(sharedUserSkills, join(localHome, '.claude', 'skills'), 'dir');

    // Legacy single-file muho dir in ~/skills/muho should auto-upgrade safely
    mkdirSync(join(sharedUserSkills, 'muho'), { recursive: true });
    writeFileSync(join(sharedUserSkills, 'muho', 'SKILL.md'), '# old muho\n');

    const registry = new SkillRegistry({ muhoHome });
    const candidates = registry.scanLocalCandidates({ homeDir: localHome });
    expect(candidates.map((c) => c.id)).toContain('my-core-skill');
    // Deduplicated across ~/.agents/skills and ~/.claude/skills
    expect(candidates.filter((c) => c.id === 'my-core-skill')).toHaveLength(1);

    // Pure-copy import
    const imported = registry.importFromLocalCopy({
      sourcePath: join(sharedUserSkills, 'my-core-skill'),
    });
    expect(imported.source.type).toBe('local_copy');
    expect(existsSync(join(muhoHome, 'skills', 'my-core-skill', 'SKILL.md'))).toBe(true);

    // Sync local machine
    const hc = new MockHcClient();
    const sync = new SkillSyncService({ registry, hc, localHomeDir: localHome });
    const res = sync.syncMachine('local');
    return res.then((syncRes) => {
      // Original user dir ~/skills/my-core-skill MUST remain an untouched real directory (NOT a symlink!)
      const origStat = lstatSync(join(sharedUserSkills, 'my-core-skill'));
      expect(origStat.isDirectory()).toBe(true);
      expect(origStat.isSymbolicLink()).toBe(false);

      // Conflict is surfaced cleanly for agents/claude, while agy & kimi got symlinked!
      const coreState = syncRes.skill_states.find((s) => s.skill_id === 'my-core-skill');
      expect(coreState?.status).toBe('conflict');
      expect(coreState?.harnesses.find((h) => h.harness === 'agents')?.status).toBe(
        'local_unmanaged',
      );
      expect(coreState?.harnesses.find((h) => h.harness === 'agy')?.status).toBe('synced');
      expect(
        lstatSync(join(localHome, '.gemini', 'config', 'skills', 'my-core-skill')).isSymbolicLink(),
      ).toBe(true);

      // Legacy muho dir upgraded cleanly to symlink
      expect(lstatSync(join(sharedUserSkills, 'muho')).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(sharedUserSkills, 'muho'))).toBe(
        resolve(join(muhoHome, 'skills', 'muho')),
      );

      // Deleting my-core-skill removes ONLY Muho symlinks, NEVER user's real ~/skills/my-core-skill!
      registry.deleteSkill('my-core-skill');
      return sync.syncMachine('local', { removeSkillIds: ['my-core-skill'] }).then(() => {
        expect(existsSync(join(sharedUserSkills, 'my-core-skill', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(localHome, '.gemini', 'config', 'skills', 'my-core-skill'))).toBe(
          false,
        );
      });
    });
  });

  it('executes two-stage delta tar.gz sync to remote machine, skips unchanged hashes, and cleans up safely', async () => {
    const muhoHome = makeTmp('muho-home-remote-');
    const localHome = makeTmp('muho-local-home-');
    const remoteHome = makeTmp('muho-remote-home-');
    const repoDir = createFakeGitSkillRepo();

    // Prepare remote installed harnesses (.claude and .kimi-code + an unmanaged custom skill)
    mkdirSync(join(remoteHome, '.claude'), { recursive: true });
    mkdirSync(join(remoteHome, '.kimi-code'), { recursive: true });
    mkdirSync(join(remoteHome, '.agents', 'skills', 'user-private-skill'), { recursive: true });
    writeFileSync(
      join(remoteHome, '.agents', 'skills', 'user-private-skill', 'SKILL.md'),
      '# do not touch\n',
    );

    const hc = new MockHcClient({
      machines: [
        { name: 'local', state: 'connected' },
        { name: 'gpu1.tailnet', state: 'connected', target: 'ssh://gpu1' },
        { name: 'gpu2.tailnet', state: 'unreachable', why: 'offline' },
      ],
    });
    const remoteSpy = attachSimulatedRemoteHome(hc, 'gpu1.tailnet', remoteHome);

    const registry = new SkillRegistry({ muhoHome });
    registry.importFromGit({ repoUrl: `file://${repoDir}` });

    const sync = new SkillSyncService({ registry, hc, localHomeDir: localHome });

    // First sync: transfers both `muho` and `diagram-design`
    const first = await sync.syncMachine('gpu1.tailnet');
    expect(first.online).toBe(true);
    expect(first.transferred_skills.sort()).toEqual(['diagram-design', 'muho']);
    expect(remoteSpy.getFileWriteCount()).toBe(2);

    // Remote cache preserves dotfiles AND matches Hub tree_hash byte-for-byte (no macOS ._* pollution)
    const remoteSkillDir = join(remoteHome, '.muho', 'skills', 'diagram-design');
    expect(existsSync(join(remoteSkillDir, 'assets', 'example.html'))).toBe(true);
    expect(existsSync(join(remoteSkillDir, '.gitignore'))).toBe(true);
    expect(existsSync(join(remoteSkillDir, '.sub', 'cfg.txt'))).toBe(true);
    expect(existsSync(join(remoteSkillDir, 'gitignore'))).toBe(false);
    const hubStats = computeSkillDirStats(registry.skillDir('diagram-design'));
    const remoteStats = computeSkillDirStats(remoteSkillDir);
    expect(remoteStats.fileCount).toBe(hubStats.fileCount);
    expect(remoteStats.treeHash).toBe(hubStats.treeHash);
    expect(
      lstatSync(join(remoteHome, '.agents', 'skills', 'diagram-design')).isSymbolicLink(),
    ).toBe(true);
    expect(
      lstatSync(join(remoteHome, '.claude', 'skills', 'diagram-design')).isSymbolicLink(),
    ).toBe(true);
    expect(
      lstatSync(join(remoteHome, '.kimi-code', 'skills', 'diagram-design')).isSymbolicLink(),
    ).toBe(true);

    // Second sync with unchanged tree_hash: ZERO tar transfers!
    const second = await sync.syncMachine('gpu1.tailnet');
    expect(second.transferred_skills).toEqual([]);
    expect(second.skipped_skills.sort()).toEqual(['diagram-design', 'muho']);
    expect(remoteSpy.getFileWriteCount()).toBe(2);

    // Delete diagram-design and sync cleanup: removes cache + symlinks, keeps user-private-skill!
    registry.deleteSkill('diagram-design');
    const afterDel = await sync.syncMachine('gpu1.tailnet', {
      removeSkillIds: ['diagram-design'],
    });
    expect(afterDel.removed_skills).toContain('diagram-design');
    expect(existsSync(join(remoteHome, '.muho', 'skills', 'diagram-design'))).toBe(false);
    expect(existsSync(join(remoteHome, '.agents', 'skills', 'diagram-design'))).toBe(false);
    expect(existsSync(join(remoteHome, '.claude', 'skills', 'diagram-design'))).toBe(false);
    expect(
      existsSync(join(remoteHome, '.agents', 'skills', 'user-private-skill', 'SKILL.md')),
    ).toBe(true);
  });

  it('rejects escaping symlinks in computeSkillDirStats', () => {
    const dir = makeTmp('muho-escape-skill-');
    const outside = makeTmp('muho-outside-');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    writeFileSync(join(dir, 'SKILL.md'), '# test\n');
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'escape.txt'));
    expect(() => computeSkillDirStats(dir)).toThrow(/escapes/i);
  });

  it('exposes /api/ui/machines and /api/ui/skills on MuhoDaemon with strict Node-token isolation', async () => {
    const muhoHome = makeTmp('muho-daemon-adr0009-');
    const localHome = makeTmp('muho-daemon-local-home-');
    const remoteHome = makeTmp('muho-daemon-remote-home-');
    const repoDir = createFakeGitSkillRepo();

    const hc = new MockHcClient({
      machines: [
        { name: 'local', state: 'connected' },
        { name: 'gpu1.tailnet', state: 'connected', target: 'ssh://gpu1' },
        { name: 'gpu2.tailnet', state: 'unreachable', why: 'offline' },
      ],
    });
    attachSimulatedRemoteHome(hc, 'gpu1.tailnet', remoteHome);

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      localHomeDir: localHome,
    });
    const info = await daemon.start(0);
    try {
      const authHeaders = {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      };

      // 1. Inspect Git repo
      const inspectRes = await fetch(`${info.url}/api/ui/skills/inspect-git`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ repo_url: `file://${repoDir}` }),
      });
      expect(inspectRes.status).toBe(200);
      const inspectJson = (await inspectRes.json()) as {
        skills: Array<{ id: string; subpath: string }>;
      };
      expect(inspectJson.skills[0].id).toBe('diagram-design');

      // 2. Import & auto-sync only `diagram-design` across online machines
      const importRes = await fetch(`${info.url}/api/ui/skills/import`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          source_type: 'git',
          repo_url: `file://${repoDir}`,
          sync: true,
        }),
      });
      expect(importRes.status).toBe(201);

      // Partial sync must NOT fabricate remote_tree_hash for unsynced `muho` in cache!
      const cachedMachinesRes = await fetch(`${info.url}/api/ui/machines`, {
        headers: authHeaders,
      });
      expect(cachedMachinesRes.status).toBe(200);
      const cachedJson = (await cachedMachinesRes.json()) as {
        machines: Array<{
          name: string;
          skill_states: Array<{
            skill_id: string;
            status: string;
            remote_tree_hash: string | null;
          }>;
        }>;
      };
      const gpu1CachedMuho = cachedJson.machines
        .find((m) => m.name === 'gpu1.tailnet')
        ?.skill_states.find((s) => s.skill_id === 'muho');
      expect(gpu1CachedMuho?.remote_tree_hash).toBeNull();
      expect(gpu1CachedMuho?.status).toBe('missing');

      // 2b. Editing built-in global skill via Settings syncs online remotes too
      const putGlobalSkill = await fetch(`${info.url}/api/ui/global/skill`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          content: '---\nname: muho\ndescription: Updated built-in\n---\n# Muho v2\n',
        }),
      });
      expect(putGlobalSkill.status).toBe(200);
      expect(existsSync(join(remoteHome, '.muho', 'skills', 'muho', 'SKILL.md'))).toBe(true);

      // 2c. Sync all enabled skills onto gpu1.tailnet
      const syncGpu1Res = await fetch(`${info.url}/api/ui/machines/gpu1.tailnet/sync-skills`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      expect(syncGpu1Res.status).toBe(200);

      // 3. List machines overview
      const machinesRes = await fetch(`${info.url}/api/ui/machines?refresh=true`, {
        headers: authHeaders,
      });
      expect(machinesRes.status).toBe(200);
      const machinesJson = (await machinesRes.json()) as {
        machines: Array<{
          name: string;
          is_hub: boolean;
          state: string;
          skills_summary: { enabled: number; synced: number; pending: number };
        }>;
      };
      const localM = machinesJson.machines.find((m) => m.name === 'local');
      const gpu1 = machinesJson.machines.find((m) => m.name === 'gpu1.tailnet');
      const gpu2 = machinesJson.machines.find((m) => m.name === 'gpu2.tailnet');
      expect(localM?.is_hub).toBe(true);
      expect(localM?.skills_summary.synced).toBe(2);
      expect(gpu1?.skills_summary.synced).toBe(2);
      expect(gpu2?.state).toBe('unreachable');
      expect(gpu2?.skills_summary.pending).toBe(2);

      // 4. Managed Node token is strictly forbidden from /api/ui/machines & /api/ui/skills
      const nodeToken = daemon.auth.issueNodeToken('m1', 'worker');
      const deniedMachines = await fetch(`${info.url}/api/ui/machines`, {
        headers: { Authorization: `Bearer ${nodeToken}` },
      });
      expect(deniedMachines.status).toBe(403);
      const deniedSkills = await fetch(`${info.url}/api/ui/skills`, {
        headers: { Authorization: `Bearer ${nodeToken}` },
      });
      expect(deniedSkills.status).toBe(403);
    } finally {
      await daemon.stop();
    }
  });
});
