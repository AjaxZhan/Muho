import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export const maxPdf = 64 * 1024 * 1024;
export const maxSyncTeX = 16 * 1024 * 1024;

export function projectPath(file: string): boolean {
  return (
    typeof file === 'string' &&
    file.length <= 1024 &&
    !/[\p{Cc}\\:]/u.test(file) &&
    file.split('/').every((part) => part && !part.startsWith('.'))
  );
}

export function inside(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

// Never create a directory through a symlink. macOS exposes system temporary
// paths via /var and /tmp, which have fixed counterparts under /private.
export function absoluteDirectory(path: string): string {
  if (!isAbsolute(path) || path.split(sep).includes('..'))
    throw new Error('Invalid paper directory');
  const absolute = resolve(path);
  if (absolute === parse(absolute).root) throw new Error('Invalid paper directory');
  if (process.platform === 'darwin' && /^\/(tmp|var)(\/|$)/.test(absolute)) {
    return join('/private', absolute);
  }
  return absolute;
}

export async function checkedDirectory(path: string, create = false): Promise<string> {
  const absolute = absoluteDirectory(path);
  let current = parse(absolute).root;
  for (const part of relative(current, absolute).split(sep)) {
    current = join(current, part);
    let info = await lstat(current, { throwIfNoEntry: !create });
    if (!info && create) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      info = await lstat(current);
    }
    if (!info?.isDirectory()) throw new Error('Unsafe paper directory');
    if (create && current === absolute && info.mode & 0o022)
      throw new Error('Unsafe cache permissions');
  }
  return current;
}

export async function readRegular(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > limit ||
      (await realpath(path)) !== path
    ) {
      throw new Error('Unsafe or oversized paper file');
    }
    const current = await stat(path);
    if (info.ino !== current.ino || info.dev !== current.dev) throw new Error('Paper file changed');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Paper file changed');
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}
