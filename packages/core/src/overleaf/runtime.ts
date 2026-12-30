import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as OlcliSdk from '@aloth/olcli';
import { DEFAULT_OVERLEAF_COOKIE_NAME } from './credentials.ts';
import { classifyOverleafError, OverleafAdapterError } from './errors.ts';
import type { Merge3WayFn, ThreeWayMergeLikeResult } from './reconcile.ts';
import type {
  OverleafAccountIdentity,
  OverleafDocSnapshot,
  OverleafEditPlan,
  OverleafProjectEntry,
  OverleafProjectPermission,
  OverleafProjectSnapshot,
  OverleafRuntimeMode,
  OverleafRuntimeProbe,
  ResolvedOverleafRuntimeMode,
} from './types.ts';

export const OLCLI_BASELINE_VERSION = '1.4.0';
export const OLCLI_MIN_NODE_MAJOR = 22;

const MAX_WORKER_STDOUT_BYTES = 64 * 1024 * 1024;
const MAX_WORKER_STDERR_BYTES = 256 * 1024;

export interface OverleafRuntimeOptions {
  preferredMode?: OverleafRuntimeMode;
  nodeBinary?: string;
  workerScriptPath?: string;
  olcliModulePath?: string;
  isolatedHomeDir?: string;
  defaultTimeoutMs?: number;
}

export interface OverleafSessionBootstrapResult {
  account: OverleafAccountIdentity;
  projectCount: number;
  emptyListSuspicious: boolean;
}

export interface OverleafProjectSnapshotResult {
  account: OverleafAccountIdentity;
  snapshot: OverleafProjectSnapshot;
}

export interface OverleafRuntimeExecutor {
  readonly mode: ResolvedOverleafRuntimeMode;
  verifySession(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafSessionBootstrapResult>;
  getProjectSnapshot(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafProjectSnapshotResult>;
  downloadProjectZip(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<Buffer>;
  readDoc(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    filePath: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafDocSnapshot>;
  planDocEdit(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    filePath: string;
    content: string;
    baseContent?: string;
    createIfMissing?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafEditPlan>;
  downloadPdf(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    resourcePath?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<Buffer>;
  merge3Way(base: string, local: string, remote: string): Promise<ThreeWayMergeLikeResult>;
  dispose(): Promise<void>;
}

type OlcliModule = typeof OlcliSdk;

let cachedEmbeddedSdk: OlcliModule | null = null;
let cachedEmbeddedSdkError: string | null = null;

export function isCompiledBunRuntime(metaUrl: string = import.meta.url): boolean {
  return (
    metaUrl.startsWith('file:///$bunfs/') ||
    metaUrl.includes('/$bunfs/') ||
    /^file:\/\/\/B:[\\/]~BUN[\\/]/i.test(metaUrl)
  );
}

export function resolveDefaultWorkerScriptPath(): string | null {
  if (isCompiledBunRuntime()) {
    return null;
  }
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    const candidate = join(dir, 'node-worker.mjs');
    return existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export function parseNodeMajorVersion(rawVersion: string): number | null {
  const match = rawVersion.trim().match(/^v?(\d+)\./);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function probeNodeBinary(nodeBinary: string = 'node'): {
  available: boolean;
  version: string | null;
  meetsFloor: boolean;
} {
  try {
    const res = spawnSync(nodeBinary, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (res.error || res.status !== 0) {
      return { available: false, version: null, meetsFloor: false };
    }
    const version = (res.stdout || '').trim();
    const major = parseNodeMajorVersion(version);
    return {
      available: Boolean(version),
      version: version || null,
      meetsFloor: major !== null && major >= OLCLI_MIN_NODE_MAJOR,
    };
  } catch {
    return { available: false, version: null, meetsFloor: false };
  }
}

/**
 * Lazily loads `@aloth/olcli` so non-Overleaf / general Missions never import
 * or evaluate it at startup. Safely catches the Bun `--compile` `/$bunfs/package.json`
 * ENOENT failure and surfaces a structured `runtime_incompatible` error instead of crashing.
 */
export async function loadEmbeddedOlcliSdk(): Promise<OlcliModule> {
  if (cachedEmbeddedSdk) return cachedEmbeddedSdk;
  if (cachedEmbeddedSdkError) {
    throw new OverleafAdapterError('runtime_incompatible', cachedEmbeddedSdkError);
  }
  try {
    const mod = await import('@aloth/olcli');
    cachedEmbeddedSdk = mod;
    return mod;
  } catch (err) {
    const classified = classifyOverleafError(err);
    cachedEmbeddedSdkError = classified.message;
    throw classified;
  }
}

export async function probeOverleafRuntime(
  options: OverleafRuntimeOptions = {},
): Promise<OverleafRuntimeProbe> {
  const compiled = isCompiledBunRuntime();
  let embeddedSdkAvailable = false;
  let embeddedSdkBlocker: string | null = null;

  try {
    await loadEmbeddedOlcliSdk();
    embeddedSdkAvailable = true;
  } catch (err) {
    embeddedSdkAvailable = false;
    embeddedSdkBlocker = err instanceof Error ? err.message : String(err);
  }

  const nodeBinary = options.nodeBinary || 'node';
  const nodeProbe = probeNodeBinary(nodeBinary);
  const workerPath = options.workerScriptPath ?? resolveDefaultWorkerScriptPath();
  const workerScriptAvailable = Boolean(workerPath && existsSync(workerPath));
  const isolatedReady = nodeProbe.available && nodeProbe.meetsFloor && workerScriptAvailable;

  const preferred = options.preferredMode ?? 'auto';
  let selectedMode: ResolvedOverleafRuntimeMode | null = null;
  if (preferred === 'embedded-sdk') {
    selectedMode = embeddedSdkAvailable ? 'embedded-sdk' : null;
  } else if (preferred === 'isolated-node') {
    selectedMode = isolatedReady ? 'isolated-node' : null;
  } else if (embeddedSdkAvailable) {
    selectedMode = 'embedded-sdk';
  } else if (isolatedReady) {
    selectedMode = 'isolated-node';
  }

  const desktopCompatibilityNote = embeddedSdkAvailable
    ? 'Embedded olcli loaded. Desktop packaging requires the pinned Bun patch for static metadata.'
    : 'Embedded olcli unavailable. Check the package patch or configure an isolated Node worker.';

  return {
    selectedMode,
    bunVersion: process.versions.bun ?? null,
    nodeCompatVersion: process.versions.node,
    isCompiledBinary: compiled,
    embeddedSdkAvailable,
    embeddedSdkBlocker,
    nodeBinaryAvailable: nodeProbe.available,
    nodeBinaryVersion: nodeProbe.version,
    nodeMeetsFloor: nodeProbe.meetsFloor,
    workerScriptAvailable,
    olcliVersion: OLCLI_BASELINE_VERSION,
    desktopCompatibilityNote,
  };
}

function normalizePermission(raw: string | undefined): OverleafProjectPermission {
  if (raw === 'owner' || raw === 'readAndWrite' || raw === 'readAndReview' || raw === 'readOnly') {
    return raw;
  }
  return 'unknown';
}

function collectProjectEntries(
  rootFolders: OlcliSdk.FolderEntry[] | undefined,
): OverleafProjectEntry[] {
  const entries: OverleafProjectEntry[] = [];
  const walk = (folder: OlcliSdk.FolderEntry, prefix: string) => {
    for (const doc of folder.docs ?? []) {
      entries.push({
        id: doc._id,
        path: prefix ? `${prefix}/${doc.name}` : doc.name,
        type: 'doc',
      });
    }
    for (const file of folder.fileRefs ?? []) {
      entries.push({
        id: file._id,
        path: prefix ? `${prefix}/${file.name}` : file.name,
        type: 'file',
      });
    }
    for (const sub of folder.folders ?? []) {
      const next = prefix ? `${prefix}/${sub.name}` : sub.name;
      walk(sub, next);
    }
  };
  for (const folder of rootFolders ?? []) {
    walk(folder, '');
  }
  return entries;
}

function raceWithTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(
      new OverleafAdapterError('login_cancelled', 'Overleaf request cancelled.'),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OverleafAdapterError('login_cancelled', 'Overleaf request cancelled.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Request timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export class EmbeddedOlcliExecutor implements OverleafRuntimeExecutor {
  readonly mode = 'embedded-sdk' as const;
  private readonly defaultTimeoutMs: number;

  constructor(options: { defaultTimeoutMs?: number } = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
  }

  async createClient(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OlcliSdk.OverleafClient> {
    const sdk = await loadEmbeddedOlcliSdk();
    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    const bootstrapPromise = sdk.OverleafClient.fromSessionCookie(
      params.cookie,
      params.instanceUrl,
      params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
      params.signal,
    );
    const client = await raceWithTimeoutAndAbort(bootstrapPromise, timeoutMs, params.signal);
    client.setGlobalTimeout(timeoutMs);
    return client;
  }

  async verifySession(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafSessionBootstrapResult> {
    const sdk = await loadEmbeddedOlcliSdk();
    const cookieName = params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME;
    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    const client = await this.createClient(params);
    const projects = await raceWithTimeoutAndAbort(client.listProjects(), timeoutMs, params.signal);
    let emptyListSuspicious = false;
    if (projects.length === 0) {
      // Guard against the midway false-positive bug in @aloth/olcli 1.4.0:
      // listProjects() does not check for a login form when the session expires
      // between bootstrap and listProjects(). Re-verify /project explicitly.
      await raceWithTimeoutAndAbort(
        sdk.OverleafClient.fromSessionCookie(
          params.cookie,
          params.instanceUrl,
          cookieName,
          params.signal,
        ),
        timeoutMs,
        params.signal,
      );
      emptyListSuspicious = true;
    }
    return {
      account: {
        accountEmail: client.accountEmail ?? null,
        accountUserId: client.accountUserId ?? null,
      },
      projectCount: projects.length,
      emptyListSuspicious,
    };
  }

  async getProjectSnapshot(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    timeoutMs?: number;
  }): Promise<OverleafProjectSnapshotResult> {
    const client = await this.createClient(params);
    const info = await client.getProjectInfo(params.projectId);
    const entries = collectProjectEntries(info.rootFolder);
    let permissionsLevel: OverleafProjectPermission = 'unknown';
    const firstDoc = entries.find((e) => e.type === 'doc');
    if (firstDoc) {
      const doc = await client.readDoc(params.projectId, firstDoc.path, { projectInfo: info });
      permissionsLevel = normalizePermission(doc.permissionsLevel);
    }
    return {
      account: {
        accountEmail: client.accountEmail ?? null,
        accountUserId: client.accountUserId ?? null,
      },
      snapshot: {
        projectId: info._id || params.projectId,
        name: info.name || params.projectId,
        rootDocId: info.rootDoc_id ?? null,
        entries,
        permissionsLevel,
      },
    };
  }

  async downloadProjectZip(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    timeoutMs?: number;
  }): Promise<Buffer> {
    const client = await this.createClient(params);
    return client.downloadProject(params.projectId, params.timeoutMs ?? this.defaultTimeoutMs);
  }

  async readDoc(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    filePath: string;
    timeoutMs?: number;
  }): Promise<OverleafDocSnapshot> {
    const client = await this.createClient(params);
    const doc = await client.readDoc(params.projectId, params.filePath);
    return {
      docId: doc.docId,
      path: doc.path,
      content: doc.content,
      version: doc.version,
      type: doc.type,
      permissionsLevel: normalizePermission(doc.permissionsLevel),
    };
  }

  async planDocEdit(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    filePath: string;
    content: string;
    baseContent?: string;
    createIfMissing?: boolean;
    timeoutMs?: number;
  }): Promise<OverleafEditPlan> {
    const client = await this.createClient(params);
    const plan = await client.planDocEdit(
      params.projectId,
      params.filePath,
      { content: params.content },
      {
        ...(params.baseContent !== undefined ? { baseContent: params.baseContent } : {}),
        ...(params.createIfMissing ? { createIfMissing: true } : {}),
      },
    );
    return {
      docId: plan.docId,
      path: plan.path,
      willCreate: plan.willCreate,
      version: plan.version,
      type: plan.type,
      permissionsLevel: normalizePermission(plan.permissionsLevel),
      changed: plan.changed,
      opCount: plan.ops.length,
      batchCount: plan.batchCount,
      before: plan.before,
      after: plan.after,
      diff: plan.diff,
      mergedRemoteChanges: Boolean(plan.mergedRemoteChanges),
    };
  }

  async downloadPdf(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    resourcePath?: string;
    timeoutMs?: number;
  }): Promise<Buffer> {
    const client = await this.createClient(params);
    return client.downloadPdf(
      params.projectId,
      params.timeoutMs ?? this.defaultTimeoutMs,
      params.resourcePath,
    );
  }

  async merge3Way(base: string, local: string, remote: string): Promise<ThreeWayMergeLikeResult> {
    const sdk = await loadEmbeddedOlcliSdk();
    return sdk.merge3Way(base, local, remote);
  }

  async dispose(): Promise<void> {
    // Embedded SDK holds no persistent child processes.
  }
}

interface WorkerSerializedError {
  name?: string;
  message?: string;
  status?: number;
  code?: string;
  detail?: string;
}

function reconstructWorkerError(serialized: WorkerSerializedError | undefined): Error {
  const err = new Error(serialized?.message || 'Isolated Overleaf worker failed.');
  if (serialized?.name) err.name = serialized.name;
  if (serialized?.status !== undefined) {
    (err as Error & { status?: number }).status = serialized.status;
  }
  if (serialized?.code !== undefined) {
    (err as Error & { code?: string }).code = serialized.code;
  }
  if (serialized?.detail !== undefined) {
    (err as Error & { detail?: string }).detail = serialized.detail;
  }
  return err;
}

/**
 * Isolated Node (>=22) subprocess executor.
 *
 * - Passes cookies ONLY over stdin JSON (never in argv or env).
 * - Strips inherited `OVERLEAF_*` env vars so host credentials cannot bleed in.
 * - Drains bounded stdout/stderr concurrently and enforces SIGTERM -> SIGKILL
 *   bounded cleanup on abort, timeout, or dispose (docs/LESSONS_LEARNED.md §4).
 */
export class IsolatedNodeOlcliExecutor implements OverleafRuntimeExecutor {
  readonly mode = 'isolated-node' as const;
  private readonly nodeBinary: string;
  private readonly workerScriptPath: string;
  private readonly olcliModulePath?: string;
  private readonly isolatedHomeDir?: string;
  private readonly defaultTimeoutMs: number;
  private readonly activeChildren = new Set<ReturnType<typeof spawn>>();

  constructor(
    options: {
      nodeBinary?: string;
      workerScriptPath?: string;
      olcliModulePath?: string;
      isolatedHomeDir?: string;
      defaultTimeoutMs?: number;
    } = {},
  ) {
    this.nodeBinary = options.nodeBinary || 'node';
    const resolvedWorker = options.workerScriptPath ?? resolveDefaultWorkerScriptPath();
    if (!resolvedWorker || !existsSync(resolvedWorker)) {
      throw new OverleafAdapterError(
        'runtime_incompatible',
        'Isolated Node worker script (node-worker.mjs) was not found on disk.',
      );
    }
    this.workerScriptPath = resolvedWorker;
    this.olcliModulePath = options.olcliModulePath;
    this.isolatedHomeDir = options.isolatedHomeDir;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
  }

  private buildWorkerEnv(): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      NODE_OPTIONS: undefined,
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      ALL_PROXY: process.env.ALL_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
      all_proxy: process.env.all_proxy,
      no_proxy: process.env.no_proxy,
      NO_COLOR: '1',
    };
    if (this.isolatedHomeDir) {
      clean.HOME = this.isolatedHomeDir;
      clean.XDG_CONFIG_HOME = this.isolatedHomeDir;
      clean.APPDATA = this.isolatedHomeDir;
    } else if (process.env.HOME) {
      clean.HOME = process.env.HOME;
    }
    if (this.olcliModulePath) {
      clean.MUHO_OLCLI_MODULE_PATH = this.olcliModulePath;
    }
    return clean;
  }

  private async runWorker<T>(
    payload: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const timeoutMs = Math.max(options.timeoutMs ?? this.defaultTimeoutMs, 1000);
    if (options.signal?.aborted) {
      throw new OverleafAdapterError('login_cancelled', 'Overleaf operation was cancelled.');
    }

    const child = spawn(this.nodeBinary, [this.workerScriptPath], {
      env: this.buildWorkerEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: false,
    });
    this.activeChildren.add(child);

    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminateChild = () => {
      if (child.exitCode !== null || child.killed) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 2000);
      killTimer.unref();
    };

    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(hardTimer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const succeed = (val: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const onAbort = () => {
        terminateChild();
        fail(new OverleafAdapterError('login_cancelled', 'Overleaf worker operation cancelled.'));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      // Give the worker generous outer headroom beyond its internal HTTP timeout so
      // SDK 429 retries or HTTP timeouts can finish and report cleanly first.
      const outerTimeoutMs = timeoutMs + 15_000;
      const hardTimer = setTimeout(() => {
        terminateChild();
        fail(
          new OverleafAdapterError(
            'timeout',
            `Isolated Overleaf Node worker timed out after ${outerTimeoutMs}ms.`,
          ),
        );
      }, outerTimeoutMs);
      hardTimer.unref();

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdoutBytes + chunk.length <= MAX_WORKER_STDOUT_BYTES) {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.length;
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBytes + chunk.length <= MAX_WORKER_STDERR_BYTES) {
          stderrChunks.push(chunk);
          stderrBytes += chunk.length;
        }
      });

      child.once('error', (err) => {
        fail(
          new OverleafAdapterError(
            'runtime_incompatible',
            `Failed to launch isolated Node worker (${this.nodeBinary}): ${err.message}`,
            { cause: err },
          ),
        );
      });

      child.once('close', (code) => {
        if (killTimer) clearTimeout(killTimer);
        this.activeChildren.delete(child);
        if (settled) return;
        const out = Buffer.concat(stdoutChunks).toString('utf8').trim();
        const errOut = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (!out) {
          fail(
            new OverleafAdapterError(
              'unknown',
              `Isolated Overleaf Node worker exited with code ${code ?? 'null'}${errOut ? `: ${errOut.slice(0, 300)}` : ''}`,
            ),
          );
          return;
        }
        try {
          const parsed = JSON.parse(out) as {
            ok?: boolean;
            result?: T;
            error?: WorkerSerializedError;
          };
          if (parsed.ok) {
            succeed(parsed.result as T);
          } else {
            fail(reconstructWorkerError(parsed.error));
          }
        } catch (parseErr) {
          fail(
            new OverleafAdapterError(
              'unknown',
              `Isolated Overleaf Node worker returned invalid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
            ),
          );
        }
      });

      child.stdin?.on('error', () => {
        // Handled by child close/error
      });
      child.stdin?.end(JSON.stringify(payload), 'utf8');
    });
  }

  async verifySession(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafSessionBootstrapResult> {
    return this.runWorker<OverleafSessionBootstrapResult>(
      {
        op: 'verifySession',
        instanceUrl: params.instanceUrl,
        cookie: params.cookie,
        cookieName: params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
      },
      { timeoutMs: params.timeoutMs, signal: params.signal },
    );
  }

  async getProjectSnapshot(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafProjectSnapshotResult> {
    return this.runWorker<OverleafProjectSnapshotResult>(
      {
        op: 'getProjectSnapshot',
        instanceUrl: params.instanceUrl,
        cookie: params.cookie,
        cookieName: params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        projectId: params.projectId,
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
      },
      { timeoutMs: params.timeoutMs, signal: params.signal },
    );
  }

  async downloadProjectZip(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<Buffer> {
    const res = await this.runWorker<{ base64: string }>(
      {
        op: 'downloadProjectZip',
        instanceUrl: params.instanceUrl,
        cookie: params.cookie,
        cookieName: params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        projectId: params.projectId,
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
      },
      { timeoutMs: params.timeoutMs, signal: params.signal },
    );
    return Buffer.from(res.base64, 'base64');
  }

  async readDoc(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    filePath: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafDocSnapshot> {
    return this.runWorker<OverleafDocSnapshot>(
      {
        op: 'readDoc',
        instanceUrl: params.instanceUrl,
        cookie: params.cookie,
        cookieName: params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        projectId: params.projectId,
        filePath: params.filePath,
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
      },
      { timeoutMs: params.timeoutMs, signal: params.signal },
    );
  }

  async planDocEdit(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    filePath: string;
    content: string;
    baseContent?: string;
    createIfMissing?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<OverleafEditPlan> {
    return this.runWorker<OverleafEditPlan>(
      {
        op: 'planDocEdit',
        instanceUrl: params.instanceUrl,
        cookie: params.cookie,
        cookieName: params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        projectId: params.projectId,
        filePath: params.filePath,
        content: params.content,
        ...(params.baseContent !== undefined ? { baseContent: params.baseContent } : {}),
        ...(params.createIfMissing ? { createIfMissing: true } : {}),
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
      },
      { timeoutMs: params.timeoutMs, signal: params.signal },
    );
  }

  async downloadPdf(params: {
    instanceUrl: string;
    cookie: string;
    cookieName?: string;
    projectId: string;
    resourcePath?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<Buffer> {
    const res = await this.runWorker<{ base64: string }>(
      {
        op: 'downloadPdf',
        instanceUrl: params.instanceUrl,
        cookie: params.cookie,
        cookieName: params.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
        projectId: params.projectId,
        ...(params.resourcePath ? { resourcePath: params.resourcePath } : {}),
        timeoutMs: params.timeoutMs ?? this.defaultTimeoutMs,
      },
      { timeoutMs: params.timeoutMs, signal: params.signal },
    );
    return Buffer.from(res.base64, 'base64');
  }

  async merge3Way(base: string, local: string, remote: string): Promise<ThreeWayMergeLikeResult> {
    return this.runWorker<ThreeWayMergeLikeResult>({
      op: 'merge3Way',
      base,
      local,
      remote,
    });
  }

  async dispose(): Promise<void> {
    const children = [...this.activeChildren];
    for (const child of children) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              try {
                child.kill('SIGKILL');
              } catch {
                // ignore
              }
              resolve();
            }, 2000);
            timer.unref();
            child.once('close', () => {
              clearTimeout(timer);
              resolve();
            });
          }),
      ),
    );
    this.activeChildren.clear();
  }
}

export async function createOverleafExecutor(
  options: OverleafRuntimeOptions = {},
): Promise<OverleafRuntimeExecutor> {
  const probe = await probeOverleafRuntime(options);
  if (!probe.selectedMode) {
    throw new OverleafAdapterError(
      'runtime_incompatible',
      `No compatible Overleaf runtime available (preferred=${options.preferredMode ?? 'auto'}, embeddedBlocker=${probe.embeddedSdkBlocker ?? 'none'}, node=${probe.nodeBinaryVersion ?? 'not found'}, worker=${probe.workerScriptAvailable}).`,
    );
  }
  if (probe.selectedMode === 'isolated-node') {
    return new IsolatedNodeOlcliExecutor({
      nodeBinary: options.nodeBinary,
      workerScriptPath: options.workerScriptPath,
      olcliModulePath: options.olcliModulePath,
      isolatedHomeDir: options.isolatedHomeDir,
      defaultTimeoutMs: options.defaultTimeoutMs,
    });
  }
  return new EmbeddedOlcliExecutor({
    defaultTimeoutMs: options.defaultTimeoutMs,
  });
}

export async function resolveMerge3WayFn(): Promise<Merge3WayFn | null> {
  try {
    const sdk = await loadEmbeddedOlcliSdk();
    return (base, local, remote) => sdk.merge3Way(base, local, remote);
  } catch {
    return null;
  }
}
