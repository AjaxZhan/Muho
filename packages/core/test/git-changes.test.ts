import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import {
  GitChangesError,
  GitChangesService,
  parseGitLogShortstat,
  parsePorcelainStatusZ,
  validateCommitSha,
  validateGitRef,
} from '../src/git/git-changes.ts';

function git(cwd: string, args: string[]): string {
  const res = Bun.spawnSync(['git', ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Dev',
      GIT_AUTHOR_EMAIL: 'dev@muho.test',
      GIT_COMMITTER_NAME: 'Test Dev',
      GIT_COMMITTER_EMAIL: 'dev@muho.test',
    },
  });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr.toString()}`);
  }
  return res.stdout.toString().trim();
}

describe('GitChangesService (local real Git repos)', () => {
  let rootDir = '';
  let repoDir = '';
  let nonGitDir = '';
  let firstSha = '';
  let secondSha = '';
  const fakeHc = {} as unknown as HcClient;
  const service = new GitChangesService(fakeHc);

  beforeAll(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'muho-git-changes-'));
    repoDir = join(rootDir, 'repo');
    nonGitDir = join(rootDir, 'plain');
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(nonGitDir, { recursive: true });

    git(repoDir, ['init', '-b', 'main']);
    writeFileSync(join(repoDir, 'README.md'), '# Muho\nhello world\n', 'utf8');
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(join(repoDir, 'src/app.ts'), 'export const v = 1;\n', 'utf8');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'chore: initial commit']);
    firstSha = git(repoDir, ['rev-parse', 'HEAD']);

    // Create a feature branch with a second commit
    git(repoDir, ['checkout', '-b', 'feat/git-tab']);
    writeFileSync(join(repoDir, 'src/app.ts'), 'export const v = 2;\nexport const ok = true;\n', 'utf8');
    git(repoDir, ['add', 'src/app.ts']);
    git(repoDir, ['commit', '-m', 'feat: bump version to 2']);
    secondSha = git(repoDir, ['rev-parse', 'HEAD']);

    // Create working tree changes: 1 modified tracked file + 1 untracked text file + 1 untracked binary file
    writeFileSync(join(repoDir, 'README.md'), '# Muho\nhello updated\nextra line\n', 'utf8');
    writeFileSync(join(repoDir, 'notes.md'), 'line one\nline two\n', 'utf8');
    writeFileSync(join(repoDir, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]));
  });

  afterAll(() => {
    if (rootDir) rmSync(rootDir, { recursive: true, force: true });
  });

  test('returns isGit=false cleanly for non-git directories', async () => {
    const overview = await service.inspectWorkspace({
      machine: 'local',
      workspacePath: nonGitDir,
    });
    expect(overview.isGit).toBe(false);
    expect(overview.workingFiles).toEqual([]);
    expect(overview.commits).toEqual([]);
    expect(overview.branchComparison).toBeNull();
  });

  test('inspectWorkspace reports branch, working tree files, recent commits, and branch comparison vs main', async () => {
    const overview = await service.inspectWorkspace({
      machine: 'local',
      workspacePath: repoDir,
      commitLimit: 10,
    });
    expect(overview.isGit).toBe(true);
    expect(overview.branch).toBe('feat/git-tab');
    expect(overview.headSha).toBe(secondSha.slice(0, overview.headSha!.length));

    const byPath = new Map(overview.workingFiles.map((f) => [f.path, f]));
    expect(byPath.get('README.md')?.status).toBe('modified');
    expect(byPath.get('README.md')?.additions).toBe(2);
    expect(byPath.get('README.md')?.deletions).toBe(1);
    expect(byPath.get('notes.md')?.status).toBe('untracked');
    expect(byPath.get('blob.bin')?.status).toBe('untracked');

    expect(overview.commits.length).toBe(2);
    expect(overview.commits[0]?.sha).toBe(secondSha);
    expect(overview.commits[0]?.subject).toBe('feat: bump version to 2');
    expect(overview.commits[0]?.filesChanged).toBe(1);
    expect(overview.commits[0]?.additions).toBe(2);
    expect(overview.commits[0]?.deletions).toBe(1);
    expect(overview.commits[1]?.sha).toBe(firstSha);

    expect(overview.branchComparison).not.toBeNull();
    expect(overview.branchComparison?.baseBranch).toBe('main');
    expect(overview.branchComparison?.commitCount).toBe(1);
    expect(overview.branchComparison?.files.map((f) => f.path)).toEqual(['src/app.ts']);
  });

  test('getCommitDetail returns metadata and changed files for any commit', async () => {
    const detail = await service.getCommitDetail({
      machine: 'local',
      workspacePath: repoDir,
      sha: secondSha,
    });
    expect(detail.sha).toBe(secondSha);
    expect(detail.subject).toBe('feat: bump version to 2');
    expect(detail.files.length).toBe(1);
    expect(detail.files[0]?.path).toBe('src/app.ts');
    expect(detail.files[0]?.status).toBe('modified');
    expect(detail.files[0]?.additions).toBe(2);
    expect(detail.files[0]?.deletions).toBe(1);
  });

  test('getFileDiff handles working modified, untracked text, untracked binary, commit, and branch diffs', async () => {
    const modDiff = await service.getFileDiff({
      machine: 'local',
      workspacePath: repoDir,
      mode: 'working',
      path: 'README.md',
    });
    expect(modDiff.binary).toBe(false);
    expect(modDiff.diff).toContain('-hello world');
    expect(modDiff.diff).toContain('+hello updated');
    expect(modDiff.additions).toBe(2);
    expect(modDiff.deletions).toBe(1);

    const untrackedDiff = await service.getFileDiff({
      machine: 'local',
      workspacePath: repoDir,
      mode: 'working',
      path: 'notes.md',
    });
    expect(untrackedDiff.status).toBe('untracked');
    expect(untrackedDiff.binary).toBe(false);
    expect(untrackedDiff.additions).toBe(2);
    expect(untrackedDiff.diff).toContain('+line one');
    expect(untrackedDiff.diff).toContain('+line two');

    const binDiff = await service.getFileDiff({
      machine: 'local',
      workspacePath: repoDir,
      mode: 'working',
      path: 'blob.bin',
    });
    expect(binDiff.binary).toBe(true);
    expect(binDiff.diff).toBe('');

    const commitDiff = await service.getFileDiff({
      machine: 'local',
      workspacePath: repoDir,
      mode: 'commit',
      path: 'src/app.ts',
      sha: secondSha,
    });
    expect(commitDiff.diff).toContain('-export const v = 1;');
    expect(commitDiff.diff).toContain('+export const v = 2;');

    const branchDiff = await service.getFileDiff({
      machine: 'local',
      workspacePath: repoDir,
      mode: 'branch',
      path: 'src/app.ts',
      baseBranch: 'main',
    });
    expect(branchDiff.diff).toContain('+export const ok = true;');
  });

  test('rejects invalid path traversal, commit SHA, and git ref inputs', async () => {
    expect(() => validateCommitSha('not-a-sha!')).toThrow(GitChangesError);
    expect(() => validateGitRef('--upload-pack=evil')).toThrow(GitChangesError);
    expect(() => validateGitRef('main..HEAD')).toThrow(GitChangesError);
    await expect(
      service.getFileDiff({
        machine: 'local',
        workspacePath: repoDir,
        mode: 'working',
        path: '../escape.txt',
      }),
    ).rejects.toThrow(GitChangesError);
  });

  test('parsers handle porcelain -z renames and shortstat blocks cleanly', () => {
    const parsed = parsePorcelainStatusZ('R  new.ts\0old.ts\0 M mod.ts\0?? untracked.html\0', new Map());
    expect(parsed.map((p) => [p.path, p.status, p.origPath])).toEqual([
      ['mod.ts', 'modified', undefined],
      ['new.ts', 'renamed', 'old.ts'],
      ['untracked.html', 'untracked', undefined],
    ]);

    const commits = parseGitLogShortstat(
      '__MUHO_COMMIT__\x1faaaa1111\x1faaaa111\x1ffix: test\x1fAlice\x1f1700000000\n 2 files changed, 10 insertions(+), 3 deletions(-)\n',
    );
    expect(commits).toHaveLength(1);
    expect(commits[0]?.filesChanged).toBe(2);
    expect(commits[0]?.additions).toBe(10);
    expect(commits[0]?.deletions).toBe(3);
  });
});
