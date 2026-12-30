import { randomUUID } from 'node:crypto';
import { OverleafAdapterError } from './errors.ts';
import { PaperPreflightError, PaperRemote } from './paper-remote.ts';
import {
  digest,
  MAX_TEXT,
  type PaperChange,
  type PaperHistoryEntry,
  PaperStore,
  type PaperVersion,
} from './paper-store.ts';
import { loadEmbeddedOlcliSdk } from './runtime.ts';
import type { OverleafAccountIdentity, OverleafCredentialInput } from './types.ts';
import { isValidOverleafProjectId, normalizeOverleafInstanceUrl } from './url.ts';

export type { PaperHistoryEntry } from './paper-store.ts';

export interface PaperSyncContext {
  directory: string;
  cacheDir: string;
  projectId: string;
  instanceUrl: string;
  credential: OverleafCredentialInput;
  generation: string;
  expectedAccount?: OverleafAccountIdentity;
  signal?: AbortSignal;
  assertCurrent?: () => void;
}
type LocalContext = Omit<PaperSyncContext, 'credential'> & { credential?: OverleafCredentialInput };

export interface PaperSyncFile {
  path: string;
  kind: 'local' | 'remote' | 'conflict' | 'merged' | 'binary' | 'deleted' | 'new';
  base?: string;
  local?: string;
  remote?: string;
  merged?: string;
  reason?: string;
}
export interface PaperSyncPreview {
  revision: string;
  files: PaperSyncFile[];
}
export interface PaperPublishInput {
  revision: string;
  files: string[];
  resolutions?: Record<string, string>;
}
export interface PaperPublishResult {
  results: Array<{ path: string; ok: boolean; error?: string }>;
}

const projects = new Map<string, Promise<void>>();

// Multiple windows, scheduled checks and retries can use different service instances.
async function locked<T>(ctx: LocalContext, run: (store: PaperStore) => Promise<T>) {
  if (!isValidOverleafProjectId(ctx.projectId)) throw new Error('Invalid paper project');
  const { instanceUrl } = normalizeOverleafInstanceUrl(ctx.instanceUrl);
  const projectId = ctx.projectId.trim().toLowerCase();
  const { generation, signal } = ctx;
  const assertActive = () => {
    signal?.throwIfAborted();
    ctx.assertCurrent?.();
    if (ctx.generation !== generation || ctx.signal !== signal)
      throw new Error('Paper binding changed');
  };
  const key = `${instanceUrl}/${projectId}`;
  const previous = projects.get(key);
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  projects.set(key, next);
  await previous;
  try {
    assertActive();
    return await run(new PaperStore({ ...ctx, instanceUrl, projectId }, assertActive));
  } finally {
    release();
    if (projects.get(key) === next) projects.delete(key);
  }
}

function paths(...trees: Map<string, unknown>[]) {
  return [...new Set(trees.flatMap((tree) => [...tree.keys()]))].sort();
}

type Session = Awaited<ReturnType<PaperRemote['connect']>>;

function classify(
  store: PaperStore,
  path: string,
  localHash: string | undefined,
  remote: PaperVersion | undefined,
  merge: Awaited<ReturnType<typeof loadEmbeddedOlcliSdk>>['merge3Way'],
): PaperSyncFile {
  const previous = store.base.get(path);
  const base = store.text(previous?.hash);
  const local = store.text(localHash);
  const current = store.text(remote?.hash);
  const file = { path, base, local, remote: current };
  if (previous && (!localHash || !remote)) {
    return {
      ...file,
      kind: 'deleted',
      reason: localHash
        ? 'Remote deletion or rename. Review both copies.'
        : 'Local deletion or rename. Cloud deletion requires manual review.',
    };
  }
  const binary =
    (remote && remote.version === undefined) ||
    (previous && base === undefined) ||
    (localHash && local === undefined) ||
    (remote && current === undefined) ||
    /\.(png|gif|jpe?g|webp|tiff?|pdf)$/i.test(path);
  if (binary) {
    const pull = remote && previous?.hash === localHash;
    return {
      path,
      kind: 'binary',
      reason: pull
        ? 'Confirm download of remote asset.'
        : 'No version protection. Both copies retained for manual review.',
    };
  }
  if (!remote) return { ...file, kind: 'new' };
  if (!localHash) return { ...file, kind: 'remote' };
  if (!previous || (previous.id && previous.id !== remote.id)) {
    return {
      ...file,
      kind: 'conflict',
      merged: local,
      reason: 'Remote document identity changed or no common baseline.',
    };
  }
  if (previous.hash === localHash) return { ...file, kind: 'remote' };
  if (previous.hash === remote.hash) return { ...file, kind: 'local' };
  if (base === undefined || local === undefined || current === undefined)
    throw new Error('Incomplete text comparison');
  const result = merge(base, local, current);
  return result.ok
    ? { ...file, kind: 'merged', merged: result.merged }
    : {
        ...file,
        kind: 'conflict',
        merged: local,
        reason: 'Overlapping or adjacent changes. Review the merged draft.',
      };
}

// Settle a journaled request only with an independent read of its exact target.
// A draft edited during a merge still descends from the approved local snapshot.
function reconcile(
  store: PaperStore,
  change: PaperChange,
  remote: PaperVersion | undefined,
  local: Map<string, string>,
) {
  const sameId = change.id === remote?.id;
  const { path, after } = change;
  if (!remote || remote.hash !== after || !sameId || remote.version === undefined) {
    const unchanged =
      sameId && remote?.hash === change.before && remote?.version === change.version;
    change.status = unchanged && local.get(path) === change.local ? 'retry' : 'review';
    return false;
  }
  let ancestor = remote;
  if (change.local && change.local !== after) {
    if (local.get(path) === change.local && store.matches(path, change.local)) {
      store.write(path, change.local, after);
      local.set(path, after);
    } else {
      // The merged text never reached disk. Keep its remote delta visible to classify()
      // so a subsequent publish merges it again or requires conflict resolution.
      ancestor = { hash: change.local, id: remote.id };
    }
  }
  store.base.set(path, ancestor);
  change.status = 'verified';
  change.verifiedVersion = remote.version;
  return true;
}

function targetFor(file: PaperSyncFile, resolution: string | undefined) {
  if (file.kind === 'conflict' || file.kind === 'merged')
    return resolution ?? (file.kind === 'merged' ? file.merged : undefined);
  if (file.kind === 'local' || file.kind === 'new') return file.local;
}

function failure(path: string, error: string) {
  return { path, ok: false, error };
}

export class PaperSyncService {
  private readonly client = new PaperRemote();

  private async inspect(ctx: PaperSyncContext, store: PaperStore) {
    const sdk = await loadEmbeddedOlcliSdk();
    const session = await this.client.connect(
      {
        ...ctx,
        projectId: ctx.projectId.trim().toLowerCase(),
        instanceUrl: normalizeOverleafInstanceUrl(ctx.instanceUrl).instanceUrl,
      },
      store,
    );
    store.assertActive();
    const { remote } = session;
    const local = store.scan();
    for (const entry of store.history) {
      for (const file of entry.files) {
        if (file.status === 'pending') reconcile(store, file, remote.get(file.path), local);
      }
    }
    const files: PaperSyncFile[] = [];
    const manifest = [];
    const originalPaths = new Map([...store.base].map(([path, item]) => [item.id, path]));
    const currentPaths = new Map([...remote].map(([path, item]) => [item.id, path]));
    for (const path of paths(store.base, local, remote)) {
      const here = local.get(path);
      const there = remote.get(path);
      const base = store.base.get(path);
      if (here === there?.hash) {
        if (!there) {
          store.base.delete(path);
          continue;
        }
        store.base.set(path, there);
      } else {
        // Pin the initial document ID even when the ZIP has no version metadata.
        if (base && !base.id && there) {
          store.base.set(
            path,
            base.hash === there.hash ? there : { hash: base.hash, id: there.id },
          );
        }
        const file = classify(store, path, here, there, sdk.merge3Way);
        const from = there?.id && originalPaths.get(there.id);
        const to = base?.id && currentPaths.get(base.id);
        if (from && from !== path)
          file.reason = `Remote document renamed from ${from}. Review both paths.`;
        if (to && to !== path)
          file.reason = `Remote document renamed to ${to}. Local copy retained.`;
        files.push(file);
      }
      manifest.push([path, store.base.get(path), here, there]);
    }
    const revision = digest(JSON.stringify([store.scope, store.account, store.attempt, manifest]));
    store.save();
    return { revision, files, session, local };
  }

  async preview(ctx: PaperSyncContext): Promise<PaperSyncPreview> {
    return locked(ctx, async (store) => {
      const { revision, files } = await this.inspect(ctx, store);
      return { revision, files };
    });
  }

  async publish(ctx: PaperSyncContext, input: PaperPublishInput): Promise<PaperPublishResult> {
    return locked(ctx, async (store) => {
      const { revision, files, session, local } = await this.inspect(ctx, store);
      if (input.revision !== revision)
        throw new Error('Paper revision changed. Review the latest differences.');
      const byPath = new Map(files.map((file) => [file.path, file]));
      const selected = new Set(input.files);
      if (
        !selected.size ||
        selected.size !== input.files.length ||
        input.files.some((path) => !byPath.has(path))
      ) {
        throw new Error('Invalid paper selection');
      }
      for (const [path, value] of Object.entries(input.resolutions ?? {})) {
        const kind = byPath.get(path)?.kind;
        if (
          !selected.has(path) ||
          (kind !== 'conflict' && kind !== 'merged') ||
          typeof value !== 'string' ||
          value.includes('\0') ||
          Buffer.byteLength(value) > MAX_TEXT
        )
          throw new Error('Invalid paper resolution');
      }
      store.checkpoint(local, 'local');
      store.attempt = randomUUID();
      const conflicts = session.creationConflicts(
        input.files.filter((path) => byPath.get(path)?.kind === 'new'),
      );
      const results: PaperPublishResult['results'] = [];
      for (const path of selected) {
        const file = byPath.get(path) as PaperSyncFile;
        if (ctx.signal?.aborted) {
          results.push(failure(path, 'Cancelled'));
          continue;
        }
        const before = session.remote.get(path);
        const here = local.get(path);
        const pull =
          file.kind === 'remote' ||
          (file.kind === 'binary' && before && here === store.base.get(path)?.hash);
        const resolution =
          input.resolutions && Object.hasOwn(input.resolutions, path)
            ? input.resolutions[path]
            : undefined;
        const text = targetFor(file, resolution)?.replace(/\r\n?/g, '\n');
        const after = pull
          ? before?.hash
          : text === undefined
            ? undefined
            : store.put(Buffer.from(text));
        const change: PaperChange = {
          path,
          revision,
          baseline: store.base.get(path),
          before: pull ? here : before?.hash,
          after,
          local: here,
          id: before?.id,
          version: before?.version,
          status: 'failed',
        };
        store.record(pull ? 'pull' : 'publish', [change]);
        if (conflicts.has(path)) {
          results.push(failure(path, 'Ambiguous project path'));
        } else if (!after) {
          results.push(failure(path, file.reason ?? 'Manual review required'));
        } else if (!store.matches(path, here)) {
          results.push(failure(path, 'Local draft changed'));
        } else if (pull && before) {
          results.push(await this.pull(ctx, store, session, change, before));
        } else {
          results.push(await this.push(ctx, store, session, change, local));
        }
        store.save();
      }
      return { results };
    });
  }

  private async pull(
    ctx: PaperSyncContext,
    store: PaperStore,
    session: Session,
    change: PaperChange,
    before: PaperVersion,
  ) {
    const { path } = change;
    store.save();
    try {
      const current = await session.readBack(path);
      if (
        current?.id !== before.id ||
        current?.version !== before.version ||
        current?.hash !== before.hash
      ) {
        return failure(path, 'Remote changed before download');
      }
      ctx.signal?.throwIfAborted();
      store.write(path, change.local, before.hash);
      store.base.set(path, before);
      change.status = 'verified';
      return { path, ok: true };
    } catch {
      return failure(path, 'Download failed or local draft changed');
    }
  }

  private async push(
    ctx: PaperSyncContext,
    store: PaperStore,
    session: Session,
    change: PaperChange,
    local: Map<string, string>,
  ) {
    const { path } = change;
    const content = store.text(change.after);
    if (content === undefined) return failure(path, 'Unsupported text');
    store.save();
    try {
      await session.push(change, content);
      const readBack = await session.readBack(path);
      store.assertActive();
      return reconcile(store, change, readBack, local)
        ? { path, ok: true }
        : failure(path, 'Remote differs from target. Review changes.');
    } catch (error) {
      const code = error instanceof OverleafAdapterError ? error.code : 'unknown';
      if (change.status !== 'pending') {
        if (error instanceof PaperPreflightError) return failure(path, error.message);
        if (code === 'ot_conflict') change.status = 'review';
        return failure(path, ctx.signal?.aborted ? 'Cancelled' : `Publish failed (${code})`);
      }
      return failure(path, `Pending verification (${code})`);
    }
  }

  async checkpoint(ctx: LocalContext, source: string): Promise<PaperHistoryEntry | null> {
    return locked(ctx, async (store) => {
      const event = store.checkpoint(store.scan(), source);
      return event ? store.describe(event) : null;
    });
  }

  async history(ctx: LocalContext): Promise<PaperHistoryEntry[]> {
    return locked(ctx, async (store) => {
      const entries: PaperHistoryEntry[] = [];
      let bytes = 0;
      for (const event of store.history) {
        const entry = store.describe(event);
        entries.push(entry);
        bytes += Buffer.byteLength(JSON.stringify(entry));
        if (bytes >= 8 * 1024 * 1024 || entries.length >= 100) break;
      }
      return entries;
    });
  }

  async restore(ctx: LocalContext, id: string): Promise<PaperPublishResult> {
    return locked(ctx, async (store) => {
      const entry = store.history.find((event) => event.id === id);
      if (!entry) throw new Error('Unknown paper history entry');
      const local = store.scan();
      store.checkpoint(local, 'local');
      const results: PaperPublishResult['results'] = [];
      for (const { path, before, after } of entry.files) {
        const target = after ?? before;
        const current = local.get(path);
        if (!target) {
          results.push(failure(path, 'No snapshot'));
          continue;
        }
        const change: PaperChange = { path, before: current, after: target, status: 'failed' };
        store.record('restore', [change]);
        store.save();
        try {
          ctx.signal?.throwIfAborted();
          store.write(path, current, target);
          change.status = 'restored';
          results.push({ path, ok: true });
        } catch {
          results.push(failure(path, 'Cannot restore over a changed draft'));
        }
        store.save();
      }
      return { results };
    });
  }
}
