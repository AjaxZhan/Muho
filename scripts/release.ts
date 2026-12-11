#!/usr/bin/env bun
/**
 * Standardized Muho Release Script
 *
 * Usage:
 *   bun run release <patch|minor|major|X.Y.Z|X.Y.Z-prerelease> [--push] [--dry-run] [--skip-checks]
 *
 * Examples:
 *   bun run release 1.0.0 --dry-run
 *   bun run release 1.0.0 --push
 *   bun run release patch --push
 *   bun run release minor --push
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');

const JSON_VERSION_FILES = [
  'package.json',
  'packages/shared/package.json',
  'packages/hc-client/package.json',
  'packages/core/package.json',
  'packages/cli/package.json',
  'apps/web/package.json',
  'apps/desktop/package.json',
  'apps/desktop/src-tauri/tauri.conf.json',
] as const;

const CARGO_TOML_FILE = 'apps/desktop/src-tauri/Cargo.toml';
const CARGO_LOCK_FILE = 'apps/desktop/src-tauri/Cargo.lock';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function fail(msg: string): never {
  console.error(`\x1b[31m✖ ${msg}\x1b[0m`);
  process.exit(1);
}

function run(cmd: string[], options?: { allowFailure?: boolean; inherit?: boolean }) {
  const proc = Bun.spawnSync(cmd, {
    cwd: REPO_ROOT,
    stdout: options?.inherit ? 'inherit' : 'pipe',
    stderr: options?.inherit ? 'inherit' : 'pipe',
  });
  const stdout = options?.inherit ? '' : Buffer.from(proc.stdout).toString('utf8').trim();
  const stderr = options?.inherit ? '' : Buffer.from(proc.stderr).toString('utf8').trim();
  if (proc.exitCode !== 0 && !options?.allowFailure) {
    fail(`Command failed (${cmd.join(' ')}): ${stderr || stdout || `exit ${proc.exitCode}`}`);
  }
  return { exitCode: proc.exitCode, stdout, stderr };
}

function printUsage(): void {
  console.log(`Usage: bun run release <patch|minor|major|X.Y.Z[-pre]> [options]

Options:
  --push          Push branch and vX.Y.Z tag to origin (triggers GitHub Releases CI)
  --dry-run       Preview version changes, commit, and tag without mutating anything
  --skip-checks   Skip local unit test / typecheck / cargo check preflight
  -h, --help      Show this help message
`);
}

function resolveTargetVersion(spec: string, currentVersion: string): string {
  const cleanSpec = spec.replace(/^v/, '').trim();
  if (SEMVER_RE.test(cleanSpec)) {
    return cleanSpec;
  }
  const m = SEMVER_RE.exec(currentVersion);
  if (!m) {
    fail(`Current root package.json version "${currentVersion}" is not valid semver`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  switch (cleanSpec) {
    case 'patch':
      return `${major}.${minor}.${patch + 1}`;
    case 'minor':
      return `${major}.${minor + 1}.0`;
    case 'major':
      return `${major + 1}.0.0`;
    default:
      fail(`Invalid version argument "${spec}". Use patch | minor | major | X.Y.Z[-prerelease]`);
  }
}

function updateJsonVersion(relPath: string, nextVersion: string, dryRun: boolean): boolean {
  const absPath = join(REPO_ROOT, relPath);
  const raw = readFileSync(absPath, 'utf8');
  const parsed = JSON.parse(raw) as { version?: string };
  if (parsed.version === nextVersion) {
    return false;
  }
  const updated = raw.replace(
    /("version"\s*:\s*")([^"]+)(")/,
    `$1${nextVersion}$3`,
  );
  if (updated === raw) {
    fail(`Could not locate "version" field in ${relPath}`);
  }
  if (!dryRun) {
    writeFileSync(absPath, updated, 'utf8');
  }
  return true;
}

function updateCargoTomlVersion(nextVersion: string, dryRun: boolean): boolean {
  const absPath = join(REPO_ROOT, CARGO_TOML_FILE);
  const raw = readFileSync(absPath, 'utf8');
  const match = /(^\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m.exec(raw);
  if (!match) {
    fail(`Could not locate [package] version in ${CARGO_TOML_FILE}`);
  }
  if (match[2] === nextVersion) {
    return false;
  }
  const updated = raw.replace(
    /(^\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
    `$1${nextVersion}$3`,
  );
  if (!dryRun) {
    writeFileSync(absPath, updated, 'utf8');
  }
  return true;
}

function updateCargoLockVersion(nextVersion: string, dryRun: boolean): boolean {
  const absPath = join(REPO_ROOT, CARGO_LOCK_FILE);
  if (!existsSync(absPath)) return false;
  const raw = readFileSync(absPath, 'utf8');
  const re = /(name = "muho-desktop"\nversion = ")([^"]+)(")/;
  const match = re.exec(raw);
  if (!match || match[2] === nextVersion) return false;
  if (!dryRun) {
    writeFileSync(absPath, raw.replace(re, `$1${nextVersion}$3`), 'utf8');
  }
  return true;
}

// Parse CLI args
const args = process.argv.slice(2);
if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
  printUsage();
  process.exit(0);
}

const dryRun = args.includes('--dry-run');
const shouldPush = args.includes('--push');
const skipChecks = args.includes('--skip-checks');
const positional = args.filter((a) => !a.startsWith('-'));

if (positional.length !== 1) {
  printUsage();
  fail('Expected exactly one version specifier: patch | minor | major | X.Y.Z[-pre]');
}

const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  version: string;
};
const nextVersion = resolveTargetVersion(positional[0], rootPkg.version);
const tagName = `v${nextVersion}`;

console.log(`\n🚀 Muho Release Plan: ${rootPkg.version} -> ${tagName}${dryRun ? ' (DRY RUN)' : ''}\n`);

// 1. Ensure clean working tree
const statusRes = run(['git', 'status', '--porcelain']);
if (statusRes.stdout.length > 0 && !dryRun) {
  fail(
    `Working tree is not clean. Commit or stash changes before releasing:\n${statusRes.stdout}`,
  );
}

// 2. Ensure tag does not already exist locally
const localTag = run(['git', 'tag', '-l', tagName]);
if (localTag.stdout === tagName) {
  fail(`Git tag "${tagName}" already exists locally`);
}

// 3. Ensure tag does not exist on origin (best-effort when remote is reachable)
const remoteTag = run(['git', 'ls-remote', '--tags', 'origin', `refs/tags/${tagName}`], {
  allowFailure: true,
});
if (remoteTag.exitCode === 0 && remoteTag.stdout.includes(`refs/tags/${tagName}`)) {
  fail(`Git tag "${tagName}" already exists on origin`);
}

// 4. Preflight verification
if (!skipChecks && !dryRun) {
  console.log('▶ Running preflight checks (core tests + web build + Tauri cargo check)...');
  run(['bun', 'test', 'packages/core/test/'], { inherit: true });
  run(['bunx', 'tsc', '-b', 'apps/web'], { inherit: true });
  run(['bun', 'run', '--cwd', 'apps/web', 'build'], { inherit: true });
  run(
    ['cargo', 'check', '--manifest-path', 'apps/desktop/src-tauri/Cargo.toml', '--offline'],
    { inherit: true },
  );
  console.log('✓ Preflight checks passed\n');
}

// 5. Sync version across all workspace manifests + Tauri config + Cargo
const changedFiles: string[] = [];
for (const rel of JSON_VERSION_FILES) {
  if (updateJsonVersion(rel, nextVersion, dryRun)) {
    changedFiles.push(rel);
  }
}
if (updateCargoTomlVersion(nextVersion, dryRun)) {
  changedFiles.push(CARGO_TOML_FILE);
}
if (updateCargoLockVersion(nextVersion, dryRun)) {
  changedFiles.push(CARGO_LOCK_FILE);
}

if (changedFiles.length > 0) {
  console.log(`▶ ${dryRun ? 'Would update' : 'Updated'} version to ${nextVersion} in:`);
  for (const f of changedFiles) {
    console.log(`  - ${f}`);
  }
} else {
  console.log(`▶ All manifests already at version ${nextVersion}`);
}

if (dryRun) {
  if (changedFiles.length > 0) {
    console.log(`▶ Would commit: chore(release): ${tagName}`);
  }
  console.log(`▶ Would create annotated tag: ${tagName}`);
  if (shouldPush) {
    console.log(`▶ Would push: git push origin HEAD && git push origin ${tagName}`);
  } else {
    console.log(`▶ Next step (without --push): git push origin HEAD && git push origin ${tagName}`);
  }
  process.exit(0);
}

// 6. Commit version bumps (if any) & create annotated tag
if (changedFiles.length > 0) {
  run(['git', 'add', ...changedFiles]);
  run(['git', 'commit', '-m', `chore(release): ${tagName}`]);
}

run(['git', 'tag', '-a', tagName, '-m', `Release ${tagName}`]);
console.log(`\n✓ Created annotated tag ${tagName}`);

// 7. Push branch + tag if requested
if (shouldPush) {
  const branch = run(['git', 'rev-parse', '--abbrev-ref', 'HEAD']).stdout;
  console.log(`▶ Pushing ${branch} and tag ${tagName} to origin...`);
  run(['git', 'push', 'origin', branch], { inherit: true });
  run(['git', 'push', 'origin', tagName], { inherit: true });
  console.log(
    `\n🎉 Released ${tagName}! Monitor GitHub Actions: https://github.com/AjaxZhan/muho/actions`,
  );
} else {
  console.log(`\nNext step to publish GitHub Release:\n  git push origin HEAD && git push origin ${tagName}`);
}
