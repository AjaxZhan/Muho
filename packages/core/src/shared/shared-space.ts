import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { HcClient } from '@muho/hc-client';
import { type MissionStore, sha256Hex, writeAtomicFile } from '../storage/mission-store.ts';

export class SharedSpaceError extends Error {
  readonly kind: 'invalid_path' | 'not_found' | 'conflict' | 'io';
  readonly hint?: string;

  constructor(
    kind: 'invalid_path' | 'not_found' | 'conflict' | 'io',
    message: string,
    hint?: string,
  ) {
    super(message);
    this.name = 'SharedSpaceError';
    this.kind = kind;
    this.hint = hint;
  }
}

export interface SharedFileEntry {
  path: string;
  type: 'file' | 'dir';
  size: number;
  mtimeMs: number;
}

export interface SharedReadResult {
  path: string;
  text: string;
  first: number;
  last: number;
  lines: number;
  sha256: string;
}

export interface SharedWriteOptions {
  mode?: 'overwrite' | 'append' | 'create_only';
  sha256?: string;
  actorNode?: string;
}

function escapesRoot(rel: string): boolean {
  return rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel);
}

/**
 * Sandboxed `missions/<id>/shared/` file service with strict `realpath` escape checks
 * and mandatory Event Ledger auditing. See docs/architecture/05-shared-and-kanban.md §1.
 */
export class SharedSpaceService {
  private readonly store: MissionStore;

  constructor(store: MissionStore) {
    this.store = store;
  }

  private resolveSafePath(
    missionId: string,
    relPath: string,
  ): { absPath: string; normRel: string } {
    const sharedRoot = this.store.missionSharedDir(missionId);
    mkdirSync(sharedRoot, { recursive: true });
    const realRoot = realpathSync(sharedRoot);

    const cleaned = relPath.replace(/^\/+/, '');
    const candidate = resolve(realRoot, cleaned);
    const relFromRoot = relative(realRoot, candidate);
    if (escapesRoot(relFromRoot)) {
      throw new SharedSpaceError(
        'invalid_path',
        `Path "${relPath}" escapes shared/ sandbox`,
        'Use a relative path inside shared/',
      );
    }

    // Walk existing ancestors via realpathSync to prevent symlink escapes
    let probe = candidate;
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (existsSync(probe)) {
      const realProbe = realpathSync(probe);
      const probeRel = relative(realRoot, realProbe);
      if (escapesRoot(probeRel)) {
        throw new SharedSpaceError(
          'invalid_path',
          `Symlink path "${relPath}" escapes shared/ sandbox`,
          'Symlinks pointing outside shared/ are disallowed',
        );
      }
    }

    return { absPath: candidate, normRel: relFromRoot.split(sep).join('/') };
  }

  list(missionId: string, subdir = ''): SharedFileEntry[] {
    const { absPath, normRel } = this.resolveSafePath(missionId, subdir);
    if (!existsSync(absPath)) {
      throw new SharedSpaceError('not_found', `Shared directory not found: ${subdir || '.'}`);
    }
    const st = statSync(absPath);
    if (!st.isDirectory()) {
      return [
        {
          path: normRel,
          type: 'file',
          size: st.size,
          mtimeMs: st.mtimeMs,
        },
      ];
    }

    const entries: SharedFileEntry[] = [];
    for (const dirent of readdirSync(absPath, { withFileTypes: true })) {
      if (dirent.name.startsWith('.tmp.')) continue;
      const full = join(absPath, dirent.name);
      const lst = lstatSync(full);
      const entryRel = normRel ? `${normRel}/${dirent.name}` : dirent.name;
      entries.push({
        path: entryRel,
        type: lst.isDirectory() ? 'dir' : 'file',
        size: lst.size,
        mtimeMs: lst.mtimeMs,
      });
    }
    entries.sort((a, b) => a.path.localeCompare(b.path));
    return entries;
  }

  read(
    missionId: string,
    relPath: string,
    options?: { offset?: number; limit?: number },
  ): SharedReadResult {
    const { absPath, normRel } = this.resolveSafePath(missionId, relPath);
    if (!existsSync(absPath) || statSync(absPath).isDirectory()) {
      throw new SharedSpaceError('not_found', `Shared file not found: ${relPath}`);
    }
    const raw = readFileSync(absPath, 'utf8');
    const allLines = raw.length === 0 ? [] : raw.split('\n');
    const first = Math.max(1, options?.offset ?? 1);
    const limit = options?.limit ?? allLines.length;
    const slice = allLines.slice(first - 1, first - 1 + limit);
    return {
      path: normRel,
      text: slice.join('\n'),
      first,
      last: first + slice.length - 1,
      lines: allLines.length,
      sha256: sha256Hex(raw),
    };
  }

  write(
    missionId: string,
    relPath: string,
    content: string,
    options?: SharedWriteOptions,
  ): { path: string; bytes: number; sha256: string } {
    if (!relPath.trim()) {
      throw new SharedSpaceError('invalid_path', 'Shared file path cannot be empty');
    }
    const { absPath, normRel } = this.resolveSafePath(missionId, relPath);
    const mode = options?.mode ?? 'overwrite';
    const exists = existsSync(absPath);

    if (mode === 'create_only' && exists) {
      throw new SharedSpaceError(
        'conflict',
        `Shared file already exists: ${normRel}`,
        'Use --mode overwrite or --mode append',
      );
    }

    if (options?.sha256) {
      const currentHash = exists ? sha256Hex(readFileSync(absPath)) : '';
      if (currentHash !== options.sha256) {
        throw new SharedSpaceError(
          'conflict',
          `SHA-256 mismatch for ${normRel}: expected ${options.sha256}, actual ${currentHash || '(missing)'}`,
          'Re-read the file and retry with the latest sha256',
        );
      }
    }

    const finalContent =
      mode === 'append' && exists ? `${readFileSync(absPath, 'utf8')}${content}` : content;

    const hash = writeAtomicFile(absPath, finalContent);
    this.store.recordWrittenHash(absPath, hash);

    this.store.appendEvent({
      missionId,
      actorNode: options?.actorNode ?? 'system',
      kind: 'shared.write',
      payload: {
        path: normRel,
        mode,
        bytes: Buffer.byteLength(finalContent, 'utf8'),
        sha256: hash,
      },
    });

    return {
      path: normRel,
      bytes: Buffer.byteLength(finalContent, 'utf8'),
      sha256: hash,
    };
  }

  /**
   * Stages a file from Hub `shared/` onto a target machine (local or remote) via `hc file.write`.
   */
  async stage(options: {
    missionId: string;
    relPath: string;
    hc: HcClient;
    machine: string;
    destPath: string;
    actorNode?: string;
  }): Promise<{ path: string; destPath: string; bytes: number }> {
    const { absPath, normRel } = this.resolveSafePath(options.missionId, options.relPath);
    if (!existsSync(absPath) || statSync(absPath).isDirectory()) {
      throw new SharedSpaceError('not_found', `Shared file not found: ${options.relPath}`);
    }
    const bytes = readFileSync(absPath);
    const res = await options.hc.fileWrite({
      on: options.machine !== 'local' ? options.machine : undefined,
      path: options.destPath,
      data: new Uint8Array(bytes),
    });

    this.store.appendEvent({
      missionId: options.missionId,
      actorNode: options.actorNode ?? 'system',
      kind: 'shared.stage',
      payload: {
        path: normRel,
        machine: options.machine,
        destPath: res.path,
        bytes: res.bytes,
      },
    });

    return { path: normRel, destPath: res.path, bytes: res.bytes };
  }
}
