import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  absoluteDirectory,
  checkedDirectory,
  inside,
  maxPdf,
  maxSyncTeX,
  projectPath,
  readRegular,
} from './compiler-files.ts';
import { querySyncTeX, type SyncTeXRequest } from './synctex.ts';
import { compileLocal } from './tectonic.ts';

export interface PaperCompileContext {
  directory: string;
  cacheDir: string;
}

const revisionId = z.string().uuid();
const preview = z.object({
  revision: revisionId,
  source: z.enum(['local', 'cloud']),
  rootDoc: z
    .string()
    .regex(/\.tex$/i)
    .refine(projectPath),
  diagnostics: z.array(
    z.object({
      file: z.string().refine(projectPath),
      line: z.number().int().positive(),
      message: z.string(),
    }),
  ),
  success: z.boolean(),
  log: z.string().optional(),
});
const reference = preview.pick({ revision: true, rootDoc: true, source: true });
const manifest = z.object({ current: preview, previous: reference.optional() });
export type PaperCompileResult = z.infer<typeof preview>;

function validPdf(data: Buffer) {
  return (
    Buffer.isBuffer(data) &&
    data.length <= maxPdf &&
    data.subarray(0, 5).toString() === '%PDF-' &&
    data.subarray(-1024).includes('%%EOF')
  );
}

async function readManifest(cache: string) {
  try {
    const data = await readRegular(join(cache, 'preview.json'), 512 * 1024);
    return manifest.parse(JSON.parse(data.toString()));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Invalid paper preview cache');
  }
}

async function artifact(ctx: PaperCompileContext, revision: string, sync = false) {
  if (!revisionId.safeParse(revision).success) throw new Error('Invalid paper revision');
  const cache = await checkedDirectory(ctx.cacheDir);
  const state = await readManifest(cache);
  const entry = state?.current.revision === revision ? state.current : state?.previous;
  if (entry?.revision !== revision) throw new Error('Paper revision unavailable');
  if (sync && entry.source !== 'local') throw new Error('SyncTeX unavailable for cloud previews');
  const path = join(cache, revision + (sync ? '.synctex.gz' : '.pdf'));
  try {
    return {
      cache,
      rootDoc: entry.rootDoc,
      data: await readRegular(path, sync ? maxSyncTeX : maxPdf),
    };
  } catch {
    throw new Error(
      sync ? 'SyncTeX unavailable for this preview' : 'PDF unavailable for this preview',
    );
  }
}

async function removeRevision(cache: string, revision: string) {
  await Promise.all(
    ['.pdf', '.synctex.gz'].map((ext) => rm(join(cache, revision + ext), { force: true })),
  );
}

// Publish the pointer last. A failed compile never replaces the last readable
// preview. Keep the preceding revision for clients still fetching its bytes.
async function publish(
  cache: string,
  result: PaperCompileResult,
  pdf: Buffer,
  sync: Buffer | undefined,
  signal: AbortSignal,
) {
  // The cloud callback or local engine may have taken up to a minute.
  // Recheck the cache path before creating any output.
  await checkedDirectory(cache);
  const state = await readManifest(cache);
  const revision = result.revision;
  const options = { mode: 0o600, flag: 'wx' };
  const temp = join(cache, `${revision}.json`);
  try {
    await writeFile(join(cache, `${revision}.pdf`), pdf, options);
    if (sync) await writeFile(join(cache, `${revision}.synctex.gz`), sync, options);
    const previous = state ? reference.parse(state.current) : undefined;
    await writeFile(temp, JSON.stringify({ current: result, previous }), options);
    // Cancellation and publication must not interleave within this Server.
    signal.throwIfAborted();
    renameSync(temp, join(cache, 'preview.json'));
  } catch (error) {
    await removeRevision(cache, revision);
    await rm(temp, { force: true });
    throw error;
  }
  if (state?.previous && state.previous.revision !== state.current.revision) {
    await removeRevision(cache, state.previous.revision).catch(() => {});
  }
}

async function cloudPdf(
  fetch: (root: string) => Promise<Buffer>,
  root: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  return Promise.race([fetch(root), aborted]);
}

export class PaperCompiler {
  private readonly active = new Map<string, AbortController>();
  private disposed = false;

  async compile(
    ctx: PaperCompileContext,
    source: 'local' | 'cloud',
    rootDoc: string,
    fetchCloudPdf?: (rootDoc: string) => Promise<Buffer>,
  ): Promise<PaperCompileResult> {
    if (this.disposed) throw new Error('Paper compiler disposed');
    if (
      !preview.shape.source.safeParse(source).success ||
      !preview.shape.rootDoc.safeParse(rootDoc).success
    ) {
      throw new Error('Invalid paper compilation request');
    }
    const key = absoluteDirectory(ctx.cacheDir);
    this.active.get(key)?.abort();
    const controller = new AbortController();
    this.active.set(key, controller);
    const timeout = AbortSignal.timeout(60_000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const revision = randomUUID();
    const result: PaperCompileResult = {
      revision,
      source,
      rootDoc,
      success: false,
      diagnostics: [],
    };
    try {
      const directory = await checkedDirectory(ctx.directory);
      if (inside(directory, key) || inside(key, directory)) throw new Error('Overlapping cache');
      const cache = await checkedDirectory(key, true);
      signal.throwIfAborted();
      let pdf: Buffer | undefined;
      let sync: Buffer | undefined;
      if (source === 'local') {
        const work = join(cache, `build-${revision}`);
        await mkdir(work, { mode: 0o700 });
        try {
          const local = await compileLocal(directory, work, rootDoc, signal);
          result.log = local.log;
          result.diagnostics = local.diagnostics ?? [];
          pdf = local.pdf;
          sync = local.sync;
        } finally {
          await rm(work, { force: true, recursive: true });
        }
      } else if (fetchCloudPdf) {
        pdf = await cloudPdf(fetchCloudPdf, rootDoc, signal);
      } else {
        result.log = 'A synced cloud preview is unavailable.';
      }
      signal.throwIfAborted();
      if (pdf && validPdf(pdf)) {
        const success = { ...result, success: true };
        await publish(cache, success, pdf, sync, signal);
        return success;
      }
      if (pdf) result.log = 'Invalid or oversized PDF';
    } catch {
      if (timeout.aborted) result.log = 'Paper compilation timed out';
      else if (signal.aborted) result.log = 'Paper compilation cancelled';
      else
        result.log =
          source === 'cloud'
            ? 'Cloud compilation failed'
            : 'Local compilation failed. Check the root document, project files and offline Tectonic cache.';
    } finally {
      if (this.active.get(key) === controller) this.active.delete(key);
    }
    if (!result.diagnostics.length) {
      result.diagnostics.push({
        file: rootDoc,
        line: 1,
        message: result.log?.slice(0, 512) || 'Compilation failed',
      });
    }
    return result;
  }

  async last(ctx: PaperCompileContext): Promise<PaperCompileResult | null> {
    try {
      const cache = await checkedDirectory(ctx.cacheDir);
      return (await readManifest(cache))?.current ?? null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async pdf(ctx: PaperCompileContext, revision: string): Promise<Buffer> {
    const { data } = await artifact(ctx, revision);
    if (!validPdf(data)) throw new Error('Invalid paper PDF');
    return data;
  }

  async synctex(ctx: PaperCompileContext, request: SyncTeXRequest) {
    const { cache, rootDoc, data } = await artifact(ctx, request.revision, true);
    const src = join(cache, `build-${request.revision}`, 'src');
    return querySyncTeX(data, src, join(src, dirname(rootDoc)), request);
  }

  dispose() {
    this.disposed = true;
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
  }
}
