import { spawn } from 'node:child_process';
import { existsSync, realpathSync, type Stats } from 'node:fs';
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { inside, maxPdf, maxSyncTeX, projectPath, readRegular } from './compiler-files.ts';
import { redactOverleafSecrets } from './credentials.ts';
import { safePart } from './paper-store.ts';

const inputExtension =
  /\.(tex|ltx|sty|cls|clo|def|cfg|fd|bib|bst|bbl|bbx|cbx|lbx|tikz|pgf|pdf|png|jpe?g|eps|svg|otf|ttf|pfb|tfm|enc|map|csv|tsv|dat|txt|xml|ist|ldf|dtx|asy)$/i;
const ignored = new Set(['node_modules', 'build', 'dist', 'out', 'target', '__pycache__']);

// The process sees a private snapshot. Do not pass project scripts, dotfiles,
// inherited server credentials, or a writable Tectonic package cache to TeX.
async function snapshot(directory: string, src: string, rootDoc: string, signal: AbortSignal) {
  const files = new Map<string, Stats>();
  let engine: string | undefined;
  let budget = 128 * 1024 * 1024;
  let entries = 0;
  async function copy(folder: string) {
    signal.throwIfAborted();
    const info = await lstat(join(directory, folder));
    if (!info.isDirectory()) throw new Error('Project directory changed');
    files.set(folder, info);
    await mkdir(join(src, folder), { mode: 0o700 });
    for (const entry of await readdir(join(directory, folder), { withFileTypes: true })) {
      signal.throwIfAborted();
      const name = join(folder, entry.name);
      if (++entries > 5000 || name.split('/').length > 32) throw new Error('Project too large');
      if (!projectPath(name) || !safePart(entry.name)) continue;
      if (entry.isSymbolicLink()) throw new Error('Symlink in project');
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name)) await copy(name);
      } else if (entry.isFile() && inputExtension.test(name)) {
        files.set(name, await lstat(join(directory, name)));
        const data = await readRegular(join(directory, name), Math.min(budget, maxPdf));
        if (name === rootDoc) {
          const magic = /^\s*%\s*!\s*tex\s+(?:ts-)?program\s*=\s*([\w-]+)/im;
          engine = magic.exec(data.toString('utf8', 0, 2048))?.[1]?.toLowerCase();
        }
        budget -= data.length;
        await writeFile(join(src, name), data, { mode: 0o600, flag: 'wx' });
      }
    }
  }
  await copy('');
  if (!files.get(rootDoc)?.isFile()) throw new Error('Missing root document');
  return { files, engine };
}

const macProfile =
  '(version 1)\n' +
  '(deny default)\n' +
  '(import "dyld-support.sb")\n' +
  '(allow process-exec (literal (param "ENGINE")))\n' +
  '(allow sysctl-read)\n' +
  '(allow file-read* file-map-executable (literal (param "ENGINE")) ' +
  '(subpath "/System/Library") (subpath "/usr/lib") (subpath "/Library/Fonts") ' +
  '(subpath "/opt/homebrew/Cellar") (subpath "/usr/local/Cellar") ' +
  '(subpath "/opt/homebrew/opt") (subpath "/usr/local/opt"))\n' +
  '(allow file-read* (literal "/dev/null") (subpath (param "CACHE")) (subpath (param "SRC")))\n' +
  '(allow file-read* file-write* (subpath (param "OUT")))';

export function tectonicCommand(work: string, rootDoc: string) {
  const search = { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin' };
  const engine = Bun.which('tectonic', search);
  if (!engine) return null;
  const binary = realpathSync(engine);
  const mac = process.platform === 'darwin';
  const cache = mac
    ? join(homedir(), 'Library/Caches/TectonicProject.Tectonic')
    : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'Tectonic');
  if (!existsSync(join(cache, 'bundles')) || realpathSync(cache) !== cache) return null;
  const src = join(work, 'src');
  const out = join(work, 'output');
  const cwd = join(src, dirname(rootDoc));
  const args = [
    '--untrusted',
    '-C',
    '--synctex',
    '--color',
    'never',
    '-o',
    out,
    '--',
    basename(rootDoc),
  ];
  const env = {
    HOME: out,
    TMPDIR: out,
    PATH: '/nonexistent',
    LANG: 'en_US.UTF-8',
    TECTONIC_CACHE_DIR: cache,
  };
  if (mac && existsSync('/usr/bin/sandbox-exec')) {
    return {
      command: '/usr/bin/sandbox-exec',
      cwd,
      env,
      args: [
        '-D',
        `ENGINE=${binary}`,
        '-D',
        `CACHE=${cache}`,
        '-D',
        `SRC=${src}`,
        '-D',
        `OUT=${out}`,
        '-p',
        macProfile,
        binary,
        ...args,
      ],
    };
  }
  const bwrap = process.platform === 'linux' && Bun.which('bwrap', search);
  if (!bwrap) return null;
  const libraries = ['/usr/lib', '/usr/lib64', '/lib', '/lib64', '/usr/share/fonts', '/etc/fonts'];
  return {
    command: bwrap,
    cwd,
    env,
    args: [
      '--unshare-all',
      '--new-session',
      '--die-with-parent',
      '--dev',
      '/dev',
      ...libraries.flatMap((path) => ['--ro-bind-try', path, path]),
      '--ro-bind',
      binary,
      '/tectonic',
      '--ro-bind',
      cache,
      cache,
      '--ro-bind',
      src,
      src,
      '--bind',
      out,
      out,
      '--chdir',
      cwd,
      '--',
      '/tectonic',
      ...args,
    ],
  };
}

function run(command: NonNullable<ReturnType<typeof tectonicCommand>>, signal: AbortSignal) {
  signal.throwIfAborted();
  const { cwd, env, args } = command;
  const child = spawn(command.command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise<{ code: number | null; log: string }>((resolve, reject) => {
    let log = '';
    let kill: ReturnType<typeof setTimeout>;
    const stop = () => {
      child.kill('SIGTERM');
      kill = setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      }, 500);
    };
    signal.addEventListener('abort', stop, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        if (log.length < 32768) log += chunk.slice(0, 32768 - log.length);
      });
    }
    child.once('error', reject);
    child.once('close', (code) => {
      clearTimeout(kill);
      signal.removeEventListener('abort', stop);
      resolve({ code, log });
    });
  });
}

export async function compileLocal(
  directory: string,
  work: string,
  rootDoc: string,
  signal: AbortSignal,
) {
  const command = tectonicCommand(work, rootDoc);
  if (!command) {
    return {
      log: 'Local compilation requires Tectonic with cached packages and an OS sandbox. Try the synced cloud preview.',
    };
  }
  const src = join(work, 'src');
  const { files, engine } = await snapshot(directory, src, rootDoc, signal);
  if (engine && !['tectonic', 'xelatex', 'xetex'].includes(engine)) {
    return {
      log: 'The requested TeX engine is incompatible with local Tectonic. Try the synced cloud preview.',
    };
  }
  const out = join(work, 'output');
  await mkdir(out, { mode: 0o700 });
  const { code, log: raw } = await run(command, signal);
  signal.throwIfAborted();
  const log = redactOverleafSecrets(
    raw.replaceAll(`${command.cwd}/`, '').replaceAll(work, '<build>').replaceAll(homedir(), '~'),
  ).trim();
  const diagnostics = [];
  for (const match of log.matchAll(/^(?:error|warning): (.+?):(\d+): (.+)$/gm)) {
    const name = relative(src, resolve(command.cwd, match[1]));
    if (!inside(src, resolve(command.cwd, match[1]))) continue;
    const file = files.has(name) ? name : `${name}.tex`;
    const line = Number(match[2]);
    if (files.get(file)?.isFile() && Number.isSafeInteger(line) && line > 0) {
      diagnostics.push({ file, line, message: match[3].slice(0, 512) });
    }
    if (diagnostics.length >= 32) break;
  }
  if (code !== 0 || log.includes('errors were issued by BibTeX')) {
    return { diagnostics, log: log || 'Local Tectonic compilation failed.' };
  }
  const base = join(out, basename(rootDoc).slice(0, -4));
  const pdf = await readRegular(`${base}.pdf`, maxPdf);
  const syncPath = `${base}.synctex.gz`;
  const sync = (await lstat(syncPath, { throwIfNoEntry: false }))
    ? await readRegular(syncPath, maxSyncTeX)
    : undefined;
  // A save by the editor or Agent while copying or typesetting can otherwise
  // make a mixed snapshot look like a successful build of the latest draft.
  for (const [name, before] of files) {
    signal.throwIfAborted();
    const after = await lstat(join(directory, name));
    if (
      after.ino !== before.ino ||
      after.ctimeMs !== before.ctimeMs ||
      after.size !== before.size
    ) {
      return { log: 'The paper changed during compilation. Compile the updated draft again.' };
    }
  }
  return { pdf, sync, diagnostics, log };
}
