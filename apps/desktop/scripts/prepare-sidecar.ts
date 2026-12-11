import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { $ } from 'bun';

const desktopDir = resolve(import.meta.dir, '..');
const repoRoot = resolve(desktopDir, '..', '..');
const cargoBin = join(process.env.HOME ?? '', '.cargo', 'bin');
const env = {
  ...process.env,
  PATH: `${cargoBin}:${process.env.PATH ?? ''}`,
};

// 1. Detect Rust host target triple for Tauri externalBin naming
const rustcInfo = (await $`rustc -vV`.env(env).text()).trim();
const hostMatch = /^host:\s*(\S+)$/m.exec(rustcInfo);
if (!hostMatch) {
  throw new Error(`Could not determine Rust host triple from rustc -vV:\n${rustcInfo}`);
}
const targetTriple = hostMatch[1];

// 2. Build latest Web UI bundle
console.log('[muho-desktop] Building apps/web...');
await $`bun --cwd ${join(repoRoot, 'apps', 'web')} build`.env(env);

// 3. Copy web dist into src-tauri/resources/web-dist for .app bundling
const webDistSrc = join(repoRoot, 'apps', 'web', 'dist');
const webDistDest = join(desktopDir, 'src-tauri', 'resources', 'web-dist');
if (!existsSync(webDistSrc)) {
  throw new Error(`Missing web dist at ${webDistSrc}`);
}
rmSync(webDistDest, { recursive: true, force: true });
mkdirSync(webDistDest, { recursive: true });
cpSync(webDistSrc, webDistDest, { recursive: true });

// 4. Compile standalone muho-daemon sidecar binary with Bun
const binariesDir = join(desktopDir, 'src-tauri', 'binaries');
mkdirSync(binariesDir, { recursive: true });
const ext = process.platform === 'win32' ? '.exe' : '';
const sidecarOut = join(binariesDir, `muho-daemon-${targetTriple}${ext}`);
const cliEntry = join(repoRoot, 'packages', 'cli', 'src', 'bin.ts');

console.log(`[muho-desktop] Compiling sidecar ${sidecarOut}...`);
const pkg = (await Bun.file(join(repoRoot, 'package.json')).json()) as { version?: string };
const version = process.env.MUHO_BUILD_VERSION?.trim() || pkg.version || '1.0.0';
const commitSha =
  process.env.MUHO_BUILD_COMMIT_SHA?.trim() ||
  (await $`git rev-parse HEAD`.cwd(repoRoot).text().catch(() => '')).trim();
const buildTime = process.env.MUHO_BUILD_TIME?.trim() || new Date().toISOString();
await $`bun build --compile --define __MUHO_VERSION__=${JSON.stringify(version)} --define __MUHO_COMMIT_SHA__=${JSON.stringify(commitSha)} --define __MUHO_BUILD_TIME__=${JSON.stringify(buildTime)} ${cliEntry} --outfile ${sidecarOut}`.env(
  env,
);
console.log('[muho-desktop] Sidecar & web resources ready.');
