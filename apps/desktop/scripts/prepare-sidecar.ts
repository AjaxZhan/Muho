import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { $ } from 'bun';

const desktopDir = resolve(import.meta.dir, '..');
const repoRoot = resolve(desktopDir, '..', '..');
const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
const env = {
  ...process.env,
  PATH: [cargoBin, process.env.PATH].filter(Boolean).join(delimiter),
};

// 1. Detect Rust target triple (allow cross-compile override via MUHO_TAURI_TARGET)
const rustcInfo = (await $`rustc -vV`.env(env).text()).trim();
const hostMatch = /^host:\s*(\S+)$/m.exec(rustcInfo);
if (!hostMatch) {
  throw new Error(`Could not determine Rust host triple from rustc -vV:\n${rustcInfo}`);
}
const targetTriple = process.env.MUHO_TAURI_TARGET?.trim() || hostMatch[1];
const bunTargetByRustTriple: Record<string, string> = {
  'aarch64-apple-darwin': 'bun-darwin-arm64',
  'x86_64-apple-darwin': 'bun-darwin-x64',
  'x86_64-unknown-linux-gnu': 'bun-linux-x64',
  'aarch64-unknown-linux-gnu': 'bun-linux-arm64',
  'x86_64-pc-windows-msvc': 'bun-windows-x64',
};
const bunTarget = bunTargetByRustTriple[targetTriple];
if (!bunTarget) throw new Error(`Unsupported sidecar target: ${targetTriple}`);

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
const ext = targetTriple.includes('-windows-') ? '.exe' : '';
const sidecarOut = join(binariesDir, `muho-daemon-${targetTriple}${ext}`);
const cliEntry = join(repoRoot, 'packages', 'cli', 'src', 'bin.ts');

console.log(`[muho-desktop] Compiling sidecar ${sidecarOut}...`);
const pkg = (await Bun.file(join(repoRoot, 'package.json')).json()) as { version?: string };
const version = process.env.MUHO_BUILD_VERSION?.trim() || pkg.version || '1.0.0';
const commitSha =
  process.env.MUHO_BUILD_COMMIT_SHA?.trim() ||
  (await $`git rev-parse HEAD`.cwd(repoRoot).text().catch(() => '')).trim();
const buildTime = process.env.MUHO_BUILD_TIME?.trim() || new Date().toISOString();
const bunCompileArgs = [
  'build',
  '--compile',
  `--target=${bunTarget}`,
  '--define',
  `__MUHO_VERSION__=${JSON.stringify(version)}`,
  '--define',
  `__MUHO_COMMIT_SHA__=${JSON.stringify(commitSha)}`,
  '--define',
  `__MUHO_BUILD_TIME__=${JSON.stringify(buildTime)}`,
  cliEntry,
  '--outfile',
  sidecarOut,
];
const compileProc = Bun.spawnSync(['bun', ...bunCompileArgs], {
  cwd: repoRoot,
  env,
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
});
if (compileProc.exitCode !== 0) {
  throw new Error(`bun build --compile failed with exit code ${compileProc.exitCode}`);
}
console.log('[muho-desktop] Sidecar & web resources ready.');
