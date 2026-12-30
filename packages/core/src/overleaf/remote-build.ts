import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { PaperRemoteError } from './remote-protocol.ts';

export interface PaperRemoteOptions {
  entry?: string;
  prebuiltDir?: string;
  tmpDir?: string;
}

export function paperTarget(platform: string): Bun.Build.CompileTarget {
  switch (platform) {
    case 'Darwin arm64':
      return 'bun-darwin-arm64';
    case 'Darwin x86_64':
      return 'bun-darwin-x64';
    case 'Linux aarch64':
    case 'Linux arm64':
      return 'bun-linux-arm64';
    case 'Linux x86_64':
      return 'bun-linux-x64';
    default:
      throw new PaperRemoteError(
        'unsupported_platform',
        'Paper workers require Linux or macOS on arm64 or x64.',
      );
  }
}

function unavailable(target: Bun.Build.CompileTarget) {
  return new PaperRemoteError(
    'runtime_incompatible',
    `Paper worker unavailable. Provide ${workerName(target)} in MUHO_PAPER_WORKER_DIR or run the Server from source with Bun and remote-worker.ts.`,
  );
}

function workerName(target: Bun.Build.CompileTarget) {
  return `paper-worker-${target.slice(4)}`;
}

// Prebuilt releases use this same entry so filtering runs before data leaves the machine.
export async function buildPaperWorker(
  entry: string,
  target: Bun.Build.CompileTarget,
  dir: string,
) {
  const supervisor = join(import.meta.dir, 'remote-supervisor.ts');
  const program = resolve(dirname(entry), '.muho-paper-bootstrap.ts');
  const outfile = join(dir, `.worker-${randomUUID()}`);
  const destination = join(dir, workerName(target));
  try {
    if (!(await lstat(entry)).isFile() || !(await lstat(supervisor)).isFile())
      throw unavailable(target);
    await Bun.build({
      target: 'bun',
      entrypoints: [program],
      files: {
        [program]: `
          if (process.argv[2] === '--muho-transport') {
            const { supervisePaperAction } = await import(${JSON.stringify(supervisor)});
            await supervisePaperAction();
          } else {
            await import(${JSON.stringify(resolve(entry))});
          }
        `,
      },
      env: 'disable',
      throw: true,
      compile: { target, outfile, autoloadDotenv: false, autoloadBunfig: false },
    });
    await chmod(outfile, 0o755);
    await rename(outfile, destination);
    return destination;
  } catch {
    throw unavailable(target);
  } finally {
    await rm(outfile, { force: true });
  }
}

async function prepareWorker(target: Bun.Build.CompileTarget, options: PaperRemoteOptions) {
  const prebuilt = options.prebuiltDir ?? process.env.MUHO_PAPER_WORKER_DIR;
  const dir = prebuilt || (await mkdtemp(join(options.tmpDir ?? tmpdir(), 'muho-paper-')));
  try {
    const directory = await lstat(dir);
    if (!isAbsolute(dir) || !directory.isDirectory() || directory.mode & 0o022)
      throw unavailable(target);
    const path = prebuilt
      ? join(dir, workerName(target))
      : await buildPaperWorker(
          options.entry ?? join(import.meta.dir, 'remote-worker.ts'),
          target,
          dir,
        );
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size === 0 || stat.size > 256 * 1024 * 1024 || stat.mode & 0o022) {
        throw unavailable(target);
      }
      const hash = createHash('sha256');
      for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
      return { file, size: stat.size, sha: hash.digest('hex') };
    } catch (error) {
      await file.close();
      throw error;
    }
  } catch {
    throw unavailable(target);
  } finally {
    // Keep the opened inode for reuse. No persistent local binary cache.
    if (!prebuilt) await rm(dir, { recursive: true, force: true });
  }
}

export class PaperWorkerCache {
  private workers = new Map<Bun.Build.CompileTarget, ReturnType<typeof prepareWorker>>();

  constructor(private readonly options: PaperRemoteOptions) {}

  get(target: Bun.Build.CompileTarget) {
    let worker = this.workers.get(target);
    if (!worker) {
      worker = prepareWorker(target, this.options);
      this.workers.set(target, worker);
      worker.catch(() => this.workers.delete(target));
    }
    return worker;
  }

  async dispose() {
    await Promise.allSettled(
      Array.from(this.workers.values(), async (worker) => (await worker).file.close()),
    );
    this.workers.clear();
  }
}
