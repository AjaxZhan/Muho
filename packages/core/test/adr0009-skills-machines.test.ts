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
import {
  computeSkillDirStats,
  MuhoDaemon,
  parseSshConfigHosts,
  parseTelemetryOutput,
  SkillRegistry,
  SkillSyncService,
} from '../src/index.ts';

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
  it('creates one workspace directory on the selected machine without overwriting or falling back', async () => {
    const hc = new MockHcClient();
    const remote = makeTmp('muho-remote-dirs-');
    attachSimulatedRemoteHome(hc, 'gpu-box', remote);
    const daemon = new MuhoDaemon({
      muhoHome: makeTmp('muho-home-dirs-'),
      localHomeDir: makeTmp('muho-home-local-'),
      hc,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
    const url = `${info.url}/api/ui/fs/dirs`;
    const create = (machine: string, parent: string, name: string) =>
      fetch(url, { method: 'POST', headers, body: JSON.stringify({ machine, parent, name }) });
    try {
      const local = makeTmp('muho-local-dirs-');
      for (const [machine, parent] of [['local', local], ['gpu-box', remote]] as const) {
        const name = "项目 'A' $(echo example)";
        const res = await create(machine, parent, name);
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual({ machine, path: join(parent, name) });
        expect(lstatSync(join(parent, name)).isDirectory()).toBe(true);
        expect((await create(machine, parent, name)).status).toBe(409);
        writeFileSync(join(parent, 'file'), 'keep');
        symlinkSync('missing', join(parent, 'link'));
        expect((await create(machine, parent, 'file')).status).toBe(409);
        expect((await create(machine, parent, 'link')).status).toBe(409);
        expect((await create(machine, join(parent, 'missing'), 'child')).status).toBe(404);
        expect(existsSync(join(parent, 'missing'))).toBe(false);
        expect(existsSync(join(parent, 'child'))).toBe(false);
      }
      for (const name of ['', '  ', '.', '..', '../escape', 'a/b', 'a\\b', 'a\nb', 'a\0b']) {
        expect((await create('local', local, name)).status).toBe(400);
      }
      expect((await create('local', '.', 'child')).status).toBe(400);
      expect((await create('', local, 'child')).status).toBe(400);
      hc.execHandler = () => {
        throw new Error('offline');
      };
      expect((await create('gpu-box', local, 'child')).status).toBe(503);
      expect(existsSync(join(local, 'child'))).toBe(false);
    } finally {
      await daemon.stop();
    }
  });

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
    mkdirSync(join(localHome, '.omp', 'agent'), { recursive: true });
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
      expect(syncRes.installed_harnesses).toContain('omp');
      expect(coreState?.harnesses.find((h) => h.harness === 'omp')?.status).toBe('synced');
      expect(
        lstatSync(join(localHome, '.omp', 'agent', 'skills', 'my-core-skill')).isSymbolicLink(),
      ).toBe(true);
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
        expect(existsSync(join(localHome, '.omp', 'agent', 'skills', 'my-core-skill'))).toBe(false);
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

  it('keeps SSH disabled across restarts, including devices with no nodes, until explicitly enabled', async () => {
    const muhoHome = makeTmp('muho-machine-pause-');
    const hc = new MockHcClient({ machines: [
      { name: 'local', state: 'connected' },
      { name: 'gpu', state: 'connected', target: 'user@lab.invalid', session: 'work', temporary: true },
      { name: 'unused', state: 'needs_login', target: 'unused.invalid' },
      { name: 'other', state: 'connected', target: 'other.invalid' },
      { name: 'custom', state: 'connected', via: true, target: 'tool' },
    ] });
    const options = {
      muhoHome, hc, enableBackgroundLoops: false,
      publicHubUrl: 'https://hub.invalid', localHomeDir: makeTmp('muho-machine-local-'),
    };
    let daemon = new MuhoDaemon(options);
    let info = await daemon.start(0);
    const request = (path: string, method = 'POST', data?: unknown) => fetch(
      `${info.url}/api/ui/machines${path}`, {
        method, headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
        body: data ? JSON.stringify(data) : undefined,
      });
    try {
      daemon.store.createMission({
        version: 1, mission: { id: 'work', name: 'Work', background: '' },
        nodes: [{
          id: 'shell', description: 'Remote', parent: null, agent: null,
          hc: { machine: 'gpu', space: 'work', tag: 'shell', address: 'gpu/t1' },
          workspace: { path: '/workspace', isolation: 'none' },
        }],
        shared: { dir: 'shared' },
      });
      expect((await request('/local/disable')).status).toBe(400);
      expect((await request('/custom/disable')).status).toBe(409);
      const nodeToken = daemon.auth.issueNodeToken('work', 'shell', 1);
      expect((await fetch(`${info.url}/api/ui/machines/gpu/disable`, {
        method: 'POST', headers: { Authorization: `Bearer ${nodeToken}` },
      })).status).toBe(403);
      expect((await request('/gpu/disable')).status).toBe(200);
      expect((await request('/unused/disable')).status).toBe(200);
      expect((await request('/gpu/disable')).status).toBe(200);
      expect((await hc.machineList()).map((m) => m.name)).toEqual(['local', 'other', 'custom']);
      await daemon.stop();
      daemon = new MuhoDaemon(options);
      info = await daemon.start(0);
      expect(daemon.store.readMissionYaml('work').nodes[0]?.hc.address).toBe('gpu/t1');
      const devices = await daemon.machines.listMachines({ refresh: true });
      expect(devices.filter((m) => m.connection_control === 'disabled').map((m) => m.name).sort())
        .toEqual(['gpu', 'unused']);
      expect(devices.find((m) => m.name === 'unused')?.total_node_count).toBe(0);
      for (const action of ['connect', 'update-hc', 'sync-skills']) {
        expect((await request('/gpu/' + action)).status).toBe(409);
      }
      expect((await request('/gpu/telemetry', 'GET')).status).toBe(409);
      expect((await request('/gpu', 'DELETE')).status).toBe(409);
      expect((await request('', 'POST', { name: 'alias', target: 'user@lab.invalid' })).status).toBe(409);
      expect((await request('/other', 'PATCH', { new_name: 'gpu' })).status).toBe(409);
      await expect(daemon.tunnelManager.ensureRoute('gpu')).rejects.toThrow('disabled');
      expect((await hc.machineList()).some((m) => m.name === 'gpu')).toBe(false);
      expect((await request('/gpu/enable')).status).toBe(200);
      expect((await hc.machineList()).find((m) => m.name === 'gpu')).toMatchObject({
        state: 'connected', target: 'user@lab.invalid', session: 'work', temporary: true,
      });
      expect((await request('/unused', 'DELETE')).status).toBe(200);
      expect((await daemon.machines.listMachines()).some((m) => m.name === 'unused')).toBe(false);
    } finally {
      await daemon.stop();
    }
  });

  it('reports incomplete shutdown, retries safely and rolls back an ambiguous add', async () => {
    const hc = new MockHcClient({ machines: [
      { name: 'gpu', state: 'connected', target: 'gpu.invalid' },
    ] });
    const daemon = new MuhoDaemon({
      muhoHome: makeTmp('muho-retry-'), localHomeDir: makeTmp('muho-retry-local-'),
      hc, enableBackgroundLoops: false,
    });
    await daemon.start(0);
    try {
      const service = daemon.machines;
      const remove = hc.machineRm.bind(hc);
      hc.machineRm = async () => { throw new Error('timeout'); };
      await expect(service.disableMachine('gpu')).rejects.toThrow('timeout');
      expect((await service.listMachines()).find((m) => m.name === 'gpu')?.connection_control)
        .toBe('unconfirmed');
      hc.machineRm = remove;
      await service.disableMachine('gpu');
      const add = hc.machineAdd.bind(hc);
      hc.machineAdd = async (params) => {
        await add(params);
        throw new Error('lost response');
      };
      await expect(service.enableMachine('gpu')).rejects.toThrow('lost response');
      expect((await hc.machineList()).some((m) => m.name === 'gpu')).toBe(false);
      hc.machineAdd = add;
      await Promise.all([service.enableMachine('gpu'), service.disableMachine('gpu')]);
      expect((await hc.machineList()).some((m) => m.name === 'gpu')).toBe(false);
      expect(service.isDisabled('gpu')).toBe(true);
    } finally {
      await daemon.stop();
    }
  });

  it('supports adding, reconnecting, renaming (with node ref sync), updating hc, safely deleting machines, and parsing telemetry', async () => {
    // 1. Parse ~/.ssh/config host suggestions
    const sshSuggestions = parseSshConfigHosts(
      [
        '# Comment line',
        'Host *',
        '  ServerAliveInterval 60',
        'Host gpu-a100 gpu-backup',
        '  HostName 10.20.30.40',
        '  User trainer',
        '  Port 2222',
        'Host devcloud',
        '  HostName 21.91.64.94',
      ].join('\n'),
      new Set(['local', 'devcloud']),
    );
    expect(sshSuggestions).toHaveLength(3);
    expect(sshSuggestions[0]).toEqual({
      alias: 'gpu-a100',
      hostname: '10.20.30.40',
      user: 'trainer',
      port: 2222,
      already_added: false,
    });
    expect(sshSuggestions.find((h) => h.alias === 'devcloud')?.already_added).toBe(true);

    // 2. Parse Linux + NVIDIA GPU telemetry output
    const linuxSample = [
      '===MUHO_SEC:OS===',
      'uname_s=Linux',
      'uname_r=6.8.0-45-generic',
      'uname_m=x86_64',
      'hostname=gpu-box-01',
      'whoami=researcher',
      '===MUHO_SEC:LINUX_OS_RELEASE===',
      'PRETTY_NAME="Ubuntu 24.04.1 LTS"',
      '===MUHO_SEC:LINUX_DMI===',
      'vendor=Dell Inc.',
      'product=PowerEdge XE9680',
      '===MUHO_SEC:LINUX_UPTIME===',
      '86400.50 12345.00',
      '===MUHO_SEC:LINUX_LOADAVG===',
      '4.25 3.80 2.95 2/812 1024',
      '===MUHO_SEC:LINUX_CPU_INFO===',
      'nproc=64',
      'Model name: AMD EPYC 9554 64-Core Processor',
      'Core(s) per socket: 32',
      'Socket(s): 1',
      '===MUHO_SEC:LINUX_CPU_STAT===',
      'cpu  1000 0 200 8800 0 0 0 0 0 0',
      'cpu  1250 0 250 9500 0 0 0 0 0 0',
      '===MUHO_SEC:LINUX_MEMINFO===',
      'MemTotal:       268435456 kB',
      'MemAvailable:   134217728 kB',
      'SwapTotal:       8388608 kB',
      'SwapFree:        6291456 kB',
      '===MUHO_SEC:IPS===',
      '10.0.1.55',
      '===MUHO_SEC:NVIDIA_SMI===',
      '0, GPU-uuid-0, NVIDIA H100 80GB HBM3, 550.90.07, 84, 61440, 81920, 66, 480.5, 700.0',
      '===MUHO_SEC:NVIDIA_APPS===',
      'GPU-uuid-0, 4210, /usr/bin/python3, 59392',
      '===MUHO_SEC:PROC_COUNT===',
      '241',
      '===MUHO_SEC:PROCS_CPU===',
      '4210 researcher 185.4 22.1 58982400 R 02:14:33 python3 train.py --epochs 10',
      '===MUHO_SEC:PROCS_MEM===',
      '4210 researcher 185.4 22.1 58982400 R 02:14:33 python3 train.py --epochs 10',
      '===MUHO_SEC:DISKS===',
      'Filesystem 1024-blocks Used Available Capacity Mounted on',
      '/dev/nvme0n1p1 1048576000 524288000 524288000 50% /',
    ].join('\n');

    const parsedLinux = parseTelemetryOutput(linuxSample, 'gpu-box');
    expect(parsedLinux.telemetry.online).toBe(true);
    expect(parsedLinux.telemetry.system.model).toBe('Dell Inc. PowerEdge XE9680');
    expect(parsedLinux.telemetry.system.os_name).toBe('Ubuntu 24.04.1 LTS');
    expect(parsedLinux.telemetry.cpu.cores_logical).toBe(64);
    expect(parsedLinux.telemetry.cpu.usage_percent).toBe(30);
    expect(parsedLinux.telemetry.memory.usage_percent).toBe(50);
    expect(parsedLinux.telemetry.gpus).toHaveLength(1);
    expect(parsedLinux.telemetry.gpus[0]?.name).toBe('NVIDIA H100 80GB HBM3');
    expect(parsedLinux.telemetry.gpus[0]?.temperature_c).toBe(66);
    expect(parsedLinux.telemetry.gpus[0]?.processes[0]?.pid).toBe(4210);
    expect(parsedLinux.telemetry.processes[0]?.name).toBe('python3');
    expect(parsedLinux.telemetry.disks[0]?.mount).toBe('/');

    // 3. Parse Darwin telemetry output
    const darwinSample = [
      '===MUHO_SEC:OS===',
      'uname_s=Darwin',
      'uname_r=25.6.0',
      'uname_m=arm64',
      'hostname=MacBook.local',
      'whoami=alice',
      '===MUHO_SEC:DARWIN_SW===',
      'ProductName:\tmacOS',
      'ProductVersion:\t26.0',
      '===MUHO_SEC:DARWIN_SYSCTL===',
      'hw.model=Mac17,4',
      'cpu.brand=Apple M5',
      'hw.ncpu=10',
      'hw.physicalcpu=10',
      'hw.memsize=34359738368',
      'vm.loadavg={ 1.50 1.25 1.10 }',
      'kern.boottime={ sec = 1700000000, usec = 0 }',
      'vm.swapusage=total = 2048.00M  used = 512.00M  free = 1536.00M',
      'now_epoch=1700010000',
      '===MUHO_SEC:DARWIN_VMSTAT===',
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages active: 500000.',
      'Pages wired down: 200000.',
      'Pages occupied by compressor: 100000.',
      '===MUHO_SEC:DARWIN_TOP===',
      'CPU usage: 15.5% user, 4.5% sys, 80.0% idle',
      '===MUHO_SEC:DARWIN_STATIC===',
      '      Model Name: MacBook Pro',
      '      Model Identifier: Mac17,4',
      '      Chip: Apple M5',
      '      Chipset Model: Apple M5',
      '      Total Number of Cores: 10',
      '      Metal Support: Metal 4',
      '===MUHO_SEC:PROC_COUNT===',
      '180',
      '===MUHO_SEC:PROCS_CPU===',
      '901 alice 22.5 1.8 524288 S 01:02:03 /usr/local/bin/bun run dev',
      '===MUHO_SEC:DISKS===',
      'Filesystem 1024-blocks Used Available Capacity Mounted on',
      '/dev/disk3s5 976562500 390625000 585937500 40% /System/Volumes/Data',
    ].join('\n');

    const parsedDarwin = parseTelemetryOutput(darwinSample, 'local');
    expect(parsedDarwin.telemetry.system.model).toBe('MacBook Pro (Mac17,4)');
    expect(parsedDarwin.telemetry.cpu.usage_percent).toBe(20);
    expect(parsedDarwin.telemetry.gpus[0]?.vendor).toBe('apple');
    expect(parsedDarwin.telemetry.gpus[0]?.cores).toBe(10);
    expect(parsedDarwin.telemetry.disks[0]?.mount).toBe('/');

    // 4. End-to-end Daemon HTTP API lifecycle for devices
    const muhoHome = makeTmp('muho-home-device-mgmt-');
    const localHome = makeTmp('muho-local-home-device-mgmt-');
    const hc = new MockHcClient({
      machines: [
        {
          name: 'offline-box',
          state: 'unreachable',
          target: 'ssh://user@10.0.0.9',
          host: 'offline-box',
          version: '0.1.22',
        },
      ],
    });
    hc.execHandler = (params) => {
      const line = params.line ?? '';
      if (line.includes('===MUHO_SEC:OS===')) {
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(linuxSample, 'utf8').toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 5,
        };
      }
      if (params.argv?.[3] === 'muho-dirs') {
        const requestedPath = params.argv[4] ?? '~';
        if (requestedPath === '/home/abc') {
          const deniedOut = ['---ERR---', 'permission_denied', '/home/abc', ''].join('\n');
          return {
            code: 0,
            signal: null,
            stdout: Buffer.from(deniedOut, 'utf8').toString('base64'),
            stderr: '',
            truncated: false,
            timed_out: false,
            ms: 2,
          };
        }
        const dirOutput = [
          '/data/home/dev',
          '---HOME---',
          '/data/home/dev',
          '---DIRS---',
          '1\tworkspace',
          '1\tmodels',
          '0\tsecret',
          '',
        ].join('\n');
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(dirOutput, 'utf8').toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 3,
        };
      }
      return {
        code: 0,
        signal: null,
        stdout: '',
        stderr: '',
        truncated: false,
        timed_out: false,
        ms: 1,
      };
    };

    const daemon = new MuhoDaemon({
      muhoHome,
      localHomeDir: localHome,
      hc,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    try {
      // Add a new remote machine
      const addRes = await fetch(`${info.url}/api/ui/machines`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          target: 'trainer@10.0.1.55',
          name: 'gpu-box',
          install: true,
          sync_skills: false,
        }),
      });
      expect(addRes.status).toBe(201);
      const addJson = (await addRes.json()) as { ok: boolean; machine: { name: string } };
      expect(addJson.ok).toBe(true);
      expect(addJson.machine.name).toBe('gpu-box');

      // Fetch live telemetry
      const telRes = await fetch(`${info.url}/api/ui/machines/gpu-box/telemetry?refresh=true`, {
        headers: authHeaders,
      });
      expect(telRes.status).toBe(200);
      const telJson = (await telRes.json()) as {
        telemetry: { online: boolean; gpus: Array<{ name: string }> };
      };
      expect(telJson.telemetry.online).toBe(true);
      expect(telJson.telemetry.gpus[0]?.name).toBe('NVIDIA H100 80GB HBM3');

      // Remote /api/ui/fs/dirs decodes base64 stdout from hc machine.exec
      const dirsRes = await fetch(`${info.url}/api/ui/fs/dirs?machine=gpu-box&path=~`, {
        headers: authHeaders,
      });
      expect(dirsRes.status).toBe(200);
      const dirsJson = (await dirsRes.json()) as {
        machine: string;
        path: string;
        home: string | null;
        dirs: Array<{ name: string; path: string; accessible: boolean }>;
      };
      expect(dirsJson.path).toBe('/data/home/dev');
      expect(dirsJson.home).toBe('/data/home/dev');
      expect(dirsJson.dirs.map((d) => ({ name: d.name, accessible: d.accessible }))).toEqual([
        { name: 'models', accessible: true },
        { name: 'secret', accessible: false },
        { name: 'workspace', accessible: true },
      ]);

      // Remote /api/ui/fs/dirs returns 403 permission_denied instead of silently jumping to $HOME
      const deniedDirRes = await fetch(
        `${info.url}/api/ui/fs/dirs?machine=gpu-box&path=${encodeURIComponent('/home/abc')}`,
        { headers: authHeaders },
      );
      expect(deniedDirRes.status).toBe(403);
      const deniedDirJson = (await deniedDirRes.json()) as {
        error: { kind: string; message: string; path?: string };
      };
      expect(deniedDirJson.error.kind).toBe('permission_denied');
      expect(deniedDirJson.error.path).toBe('/home/abc');

      // Reconnect offline machine
      const connRes = await fetch(`${info.url}/api/ui/machines/offline-box/connect`, {
        method: 'POST',
        headers: authHeaders,
      });
      expect(connRes.status).toBe(200);
      const connJson = (await connRes.json()) as { machine: { state: string } };
      expect(connJson.machine.state).toBe('connected');

      // Update remote hc
      const updRes = await fetch(`${info.url}/api/ui/machines/gpu-box/update-hc`, {
        method: 'POST',
        headers: authHeaders,
      });
      expect(updRes.status).toBe(200);

      // Create a mission node referencing gpu-box to verify rename sync & safe delete guard
      daemon.store.createMission({
        version: 1,
        mission: { id: 'dev-m1', name: 'Device Test', background: '' },
        nodes: [
          {
            id: 'trainer',
            description: 'GPU training runner',
            parent: null,
            hc: { machine: 'gpu-box', space: 'dev', tag: 'train', address: null },
            workspace: { path: '/workspace', isolation: 'none' },
            agent: null,
          },
        ],
        shared: { dir: 'shared' },
      });

      // Delete without force is blocked with 409 when Mission nodes reference it
      const blockedDel = await fetch(`${info.url}/api/ui/machines/gpu-box`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      expect(blockedDel.status).toBe(409);

      // Rename updates both hc and mission node references
      const renameRes = await fetch(`${info.url}/api/ui/machines/gpu-box`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ new_name: 'gpu-h100', update_references: true }),
      });
      expect(renameRes.status).toBe(200);
      const renameJson = (await renameRes.json()) as { updated_nodes: number };
      expect(renameJson.updated_nodes).toBe(1);
      expect(daemon.store.readMissionYaml('dev-m1').nodes[0]?.hc.machine).toBe('gpu-h100');

      // Force delete succeeds
      const forceDel = await fetch(`${info.url}/api/ui/machines/gpu-h100?force=true`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      expect(forceDel.status).toBe(200);

      // Hub `local` cannot be deleted
      const localDel = await fetch(`${info.url}/api/ui/machines/local`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      expect(localDel.status).toBe(400);
    } finally {
      await daemon.stop();
    }
  });
});
