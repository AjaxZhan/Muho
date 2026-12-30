import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { z } from 'zod';

export const MAX_TEXT = 512 * 1024;
const MAX_FILE = 16 * 1024 * 1024;
export const MAX_TREE = 64 * 1024 * 1024;
export const MAX_FILES = 4000;

export function digest(content: Buffer | string) {
  return createHash('sha256').update(content).digest('hex');
}

// Only paper sources and assets participate, including when replaying a saved history entry.
const source =
  /\.(tex|ltx|latex|bib|bst|bbx|cbx|cls|sty|clo|cfg|def|dtx|ins|tikz|pgf|asy|md|txt|csv|tsv|dat|svg|eps|ps|pdf|jpe?g|png|gif|webp|tiff?)$/i;
const excluded =
  /^(?:\.|_minted-|(?:tmp|temp|build|dist|out|output|cache|logs?|node_modules|__MACOSX|runs|wandb|checkpoints)$|(?:credentials?|secrets?|passwords?|cookies?|tokens?|auth|id_rsa|id_ed25519|private[_-]?key)(?:[._-]|$))/i;

export function safePart(part: string) {
  return part !== '' && !/[/\\:\p{Cc}]/u.test(part) && !/[. ]$/.test(part) && !excluded.test(part);
}

export function paperPath(path: string) {
  const parts = path.split('/');
  return (
    parts.length <= 32 &&
    parts.every(safePart) &&
    source.test(path) &&
    !/(^|\/)(?:output\.pdf|(?:agents|claude|gemini)\.md)$/i.test(path)
  );
}

function directory(path: string) {
  if (!isAbsolute(path) || !lstatSync(path).isDirectory())
    throw new Error('Unsafe paper directory');
  return realpathSync(path);
}

function filePath(root: string, path: string, create = false) {
  if (!paperPath(path) || directory(root) !== root) throw new Error('Unsafe paper path');
  let parent = root;
  for (const part of path.split('/').slice(0, -1)) {
    parent = join(parent, part);
    if (create && !lstatSync(parent, { throwIfNoEntry: false })) mkdirSync(parent, { mode: 0o700 });
    if (directory(parent) !== parent) throw new Error('Unsafe paper parent');
  }
  return join(root, path);
}

function readRegular(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE)
      throw new Error('Unsafe or oversized paper file');
    const data = readFileSync(fd);
    if (data.length !== stat.size) throw new Error('Paper changed while reading');
    return data;
  } finally {
    closeSync(fd);
  }
}

function atomic(path: string, content: Buffer, check?: () => void) {
  const tmp = join(dirname(path), `.tmp.muho-paper-${randomUUID()}`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    check?.();
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const file = z.string().refine(paperPath);
const version = z.object({
  hash,
  id: z.string().optional(),
  version: z.number().int().nonnegative().optional(),
});
const change = z.object({
  path: file,
  revision: hash.optional(),
  baseline: version.optional(),
  before: hash.optional(),
  after: hash.optional(),
  local: hash.optional(),
  id: z.string().optional(),
  version: z.number().int().optional(),
  verifiedVersion: z.number().int().optional(),
  status: z.enum(['pending', 'verified', 'retry', 'review', 'failed', 'saved', 'restored']),
});
const event = z.object({
  id: z.string(),
  at: z.number(),
  source: z.string(),
  files: z.array(change),
});
const manifest = z.object({
  scope: z.string(),
  account: z.string().optional(),
  attempt: z.string().optional(),
  base: z.array(z.tuple([file, version])),
  observed: z.array(z.tuple([file, hash])),
  history: z.array(event),
});
export type PaperVersion = z.infer<typeof version>;
export type PaperChange = z.infer<typeof change>;
export type PaperEvent = z.infer<typeof event>;
export interface PaperHistoryEntry {
  id: string;
  at: number;
  source: string;
  files: Array<{ path: string; before?: string; after?: string; status: PaperChange['status'] }>;
}

export class PaperStore {
  readonly root: string;
  readonly cache: string;
  readonly scope: string;
  readonly base: Map<string, PaperVersion>;
  readonly observed: Map<string, string>;
  readonly history: PaperEvent[];
  private savedDigest?: string;
  account?: string;
  attempt?: string;

  constructor(
    ctx: {
      directory: string;
      cacheDir: string;
      generation: string;
      instanceUrl: string;
      projectId: string;
    },
    readonly assertActive: () => void = () => {},
  ) {
    this.root = directory(ctx.directory);
    const cache = directory(ctx.cacheDir);
    if (
      !ctx.generation ||
      this.root === cache ||
      cache.startsWith(this.root + sep) ||
      this.root.startsWith(cache + sep)
    ) {
      throw new Error('Paper and cache directories must be isolated');
    }
    this.cache = join(cache, 'sync');
    this.scope = JSON.stringify([ctx.instanceUrl, ctx.projectId, ctx.generation, this.root]);
    if (!lstatSync(this.cache, { throwIfNoEntry: false })) mkdirSync(this.cache, { mode: 0o700 });
    this.checkCache();
    const index = join(this.cache, 'index.json');
    const binding = join(cache, 'account');
    const bound = lstatSync(binding, { throwIfNoEntry: false })
      ? readRegular(binding).toString('utf8').trim()
      : undefined;
    if (bound !== undefined && !/^[a-f0-9]{16}$/.test(bound))
      throw new Error('Invalid paper account fingerprint');
    if (lstatSync(index, { throwIfNoEntry: false })) {
      const data = readRegular(index);
      this.savedDigest = digest(data);
      const state = manifest.parse(JSON.parse(data.toString('utf8')));
      if (state.scope !== this.scope) throw new Error('Paper binding changed');
      if (bound && state.account && bound !== state.account)
        throw new Error('Paper binding account changed');
      this.base = new Map(state.base);
      this.observed = new Map(state.observed);
      this.history = state.history;
      this.account = state.account ?? bound;
      this.attempt = state.attempt;
    } else {
      const initial = join(cache, 'base');
      if (directory(initial) !== initial) throw new Error('Invalid initial paper baseline');
      this.observed = this.scan(initial);
      this.base = new Map(Array.from(this.observed, ([path, hash]) => [path, { hash }]));
      const unbased = join(cache, 'unbased.json');
      if (lstatSync(unbased, { throwIfNoEntry: false })) {
        const differences = z.array(z.string()).parse(JSON.parse(readRegular(unbased).toString('utf8')));
        for (const path of differences) this.base.delete(path);
      }
      this.history = [];
      this.account = bound;
      this.save();
    }
  }

  private checkCache() {
    if (directory(this.cache) !== this.cache || (lstatSync(this.cache).mode & 0o077) !== 0)
      throw new Error('Unsafe paper cache');
  }

  private checkIndex() {
    const index = join(this.cache, 'index.json');
    const current = lstatSync(index, { throwIfNoEntry: false })
      ? digest(readRegular(index))
      : undefined;
    if (current !== this.savedDigest)
      throw new Error('Paper history changed during synchronization');
  }

  beforeMutation(change: PaperChange) {
    this.assertActive();
    if (!this.matches(change.path, change.local)) throw new Error('Local draft changed');
    if (change.status === 'pending') {
      // A retry or a second request after creation must still belong to this journal.
      this.checkCache();
      this.checkIndex();
      return;
    }
    change.status = 'pending';
    this.save();
  }

  save() {
    this.checkCache();
    const data = Buffer.from(
      JSON.stringify({
        scope: this.scope,
        account: this.account,
        attempt: this.attempt,
        base: [...this.base],
        observed: [...this.observed],
        history: this.history,
      }),
    );
    if (data.length > MAX_FILE) throw new Error('Paper history index too large');
    const next = digest(data);
    if (next === this.savedDigest) return;
    const index = join(this.cache, 'index.json');
    atomic(index, data, () => this.checkIndex());
    this.savedDigest = next;
  }

  // History, pending requests and the baseline share immutable content-addressed blobs.
  put(data: Buffer) {
    if (data.length > MAX_FILE) throw new Error('Oversized paper file');
    this.checkCache();
    const key = digest(data);
    const dst = join(this.cache, key);
    if (!lstatSync(dst, { throwIfNoEntry: false })) atomic(dst, data);
    else if (digest(readRegular(dst)) !== key) throw new Error('Damaged paper snapshot');
    return key;
  }

  get(key: string) {
    this.checkCache();
    const data = readRegular(join(this.cache, hash.parse(key)));
    if (digest(data) !== key) throw new Error('Damaged paper snapshot');
    return data;
  }

  text(key?: string) {
    if (!key) return;
    if (lstatSync(join(this.cache, hash.parse(key))).size > MAX_TEXT) return;
    const data = this.get(key);
    if (data.length > MAX_TEXT || data.includes(0)) return;
    const value = data.toString('utf8');
    return Buffer.from(value).equals(data) ? value : undefined;
  }

  scan(root = this.root) {
    const result = new Map<string, string>();
    let bytes = 0;
    let count = 0;
    const walk = (prefix: string) => {
      const folder = join(root, prefix.slice(0, -1));
      if (directory(folder) !== folder) throw new Error('Unsafe paper folder');
      const entries = readdirSync(folder, { withFileTypes: true });
      const names = new Set(entries.map((e) => e.name.toLowerCase()));
      for (const entry of entries) {
        if (!safePart(entry.name)) continue;
        if (++count > MAX_FILES) throw new Error('Too many paper files');
        const path = prefix + entry.name;
        if (entry.isDirectory()) {
          if (path.split('/').length >= 32) throw new Error('Paper directory too deep');
          walk(`${path}/`);
        } else if (entry.isFile() && paperPath(path)) {
          if (/\.pdf$/i.test(path) && names.has(`${entry.name.slice(0, -4).toLowerCase()}.tex`))
            continue;
          const data = readRegular(filePath(root, path));
          bytes += data.length;
          if (bytes > MAX_TREE) throw new Error('Paper project too large');
          result.set(path, this.put(data));
        }
      }
    };
    walk('');
    return result;
  }

  matches(path: string, expected: string | undefined) {
    try {
      return digest(readRegular(filePath(this.root, path))) === expected;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' && expected === undefined;
    }
  }

  write(path: string, expected: string | undefined, target: string) {
    this.assertActive();
    const destination = filePath(this.root, path, true);
    atomic(destination, this.get(target), () => {
      if (!this.matches(path, expected)) throw new Error('Local draft changed');
    });
    this.observed.set(path, target);
  }

  record(source: string, files: PaperChange[]) {
    const entry = { id: randomUUID(), source, at: Date.now(), files };
    this.history.unshift(entry);
    return entry;
  }

  checkpoint(local: Map<string, string>, source: string) {
    const files: PaperChange[] = [];
    for (const path of new Set([...this.observed.keys(), ...local.keys()])) {
      const before = this.observed.get(path);
      const after = local.get(path);
      if (before === after) continue;
      files.push({ path, before, after, status: 'saved' });
      if (after) this.observed.set(path, after);
      else this.observed.delete(path);
    }
    if (!files.length) return null;
    const entry = this.record(source, files);
    this.save();
    return entry;
  }

  describe(entry: PaperEvent): PaperHistoryEntry {
    return {
      ...entry,
      files: entry.files.map(({ path, before, after, status }) => ({
        path,
        before: this.text(before),
        after: this.text(after),
        status,
      })),
    };
  }
}
