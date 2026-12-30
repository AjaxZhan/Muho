import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { chmod, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { type HcClient, HcRpcError } from '@muho/hc-client';

export const MAX_PREVIEW_TEXT_BYTES = 512 * 1024;
export const MAX_EDIT_TEXT_BYTES = MAX_PREVIEW_TEXT_BYTES;
export const MAX_PREVIEW_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
export const MAX_PREVIEW_HTML_BYTES = MAX_DOCUMENT_BYTES;
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_REMOTE_DOWNLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_DIR_ENTRIES = 1000;
const BINARY_SNIFF_BYTES = 8192;

export type MissionFileScope = 'shared' | `node:${string}`;

export type MissionFilesErrorKind =
  | 'invalid_path'
  | 'not_found'
  | 'not_a_directory'
  | 'is_a_directory'
  | 'permission_denied'
  | 'symlink_outside_root'
  | 'broken_symlink'
  | 'conflict'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'machine_offline'
  | 'timeout'
  | 'io';

export class MissionFilesError extends Error {
  readonly kind: MissionFilesErrorKind;
  readonly httpStatus: number;
  readonly path?: string;
  readonly meta?: { mtimeMs?: number; size?: number };

  constructor(
    kind: MissionFilesErrorKind,
    message: string,
    options?: { path?: string; meta?: { mtimeMs?: number; size?: number } },
  ) {
    super(message);
    this.name = 'MissionFilesError';
    this.kind = kind;
    this.path = options?.path;
    this.meta = options?.meta;
    this.httpStatus = mapErrorKindToStatus(kind);
  }
}

function mapErrorKindToStatus(kind: MissionFilesErrorKind): number {
  switch (kind) {
    case 'invalid_path':
    case 'not_a_directory':
    case 'is_a_directory':
      return 400;
    case 'permission_denied':
    case 'symlink_outside_root':
      return 403;
    case 'not_found':
    case 'broken_symlink':
      return 404;
    case 'conflict':
      return 409;
    case 'payload_too_large':
      return 413;
    case 'unsupported_media_type':
      return 415;
    case 'machine_offline':
      return 503;
    case 'timeout':
      return 504;
    default:
      return 500;
  }
}

export interface MissionFileEntry {
  name: string;
  /** POSIX-normalized path relative to scope root (e.g. "docs/adr/0012.md"). */
  path: string;
  type: 'dir' | 'file' | 'symlink';
  symlinkTargetKind?: 'dir' | 'file' | 'broken' | 'outside_root';
  size: number;
  mtimeMs: number;
  readable: boolean;
}

export interface MissionFileListResponse {
  scope: MissionFileScope;
  machine: string;
  rootPath: string;
  path: string;
  entries: MissionFileEntry[];
  truncated: boolean;
  totalCount: number;
}

export type MissionFileReadStatus = 'ok' | 'too_large' | 'binary' | 'image';

export interface MissionFileReadResponse {
  scope: MissionFileScope;
  machine: string;
  path: string;
  /** Canonical absolute path on the target machine (for manual inspection/copy). */
  absPath: string;
  /** True when opened via explicit single-file external path (e.g. /tmp/plan.md from terminal Cmd+Click). */
  isExternal?: boolean;
  name: string;
  size: number;
  mtimeMs: number;
  maxPreviewBytes: number;
  status: MissionFileReadStatus;
  isMarkdown?: boolean;
  language?: string;
  lineCount?: number;
  content?: string;
}

export type MissionFileCachedReadResult =
  | { notModified: true; etag: string }
  | { notModified: false; data: MissionFileReadResponse; etag?: string };

export interface MissionFileWriteResponse {
  scope: MissionFileScope;
  machine: string;
  path: string;
  absPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  lineCount: number;
  etag?: string;
}

export function buildFileMetaEtag(meta: {
  ino?: number;
  size: number;
  mtimeMs: number;
  status?: string;
}): string | undefined {
  if (meta.mtimeMs <= 0 && !meta.ino) return undefined;
  const inoPart = (meta.ino ?? 0).toString(36);
  const sizePart = Math.max(0, Math.round(meta.size)).toString(36);
  const mtimePart = Math.max(0, Math.round(meta.mtimeMs)).toString(36);
  const statusPart = meta.status ? `-${meta.status}` : '';
  return `W/"${inoPart}-${sizePart}-${mtimePart}${statusPart}"`;
}

function stripWeakEtagPrefix(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2).trim() : trimmed;
}

export function etagMatches(
  ifNoneMatchHeader: string | undefined | null,
  etag: string | undefined | null,
): boolean {
  if (!ifNoneMatchHeader || !etag) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;
  const target = stripWeakEtagPrefix(etag);
  return trimmed.split(',').some((candidate) => stripWeakEtagPrefix(candidate) === target);
}

export interface MissionFileRawImageResult {
  bytes: Uint8Array;
  mime: string;
  size: number;
  absPath: string;
}

interface RawDocument {
  content: string;
  name: string;
  size: number;
  absPath: string;
  machine: string;
}

export interface MissionFileRawHtmlResult extends Omit<RawDocument, 'content'> {
  html: string;
}

export type MissionFileDownloadResult =
  | {
      kind: 'local_file';
      realPath: string;
      name: string;
      size: number;
      absPath: string;
      machine: 'local';
    }
  | {
      kind: 'bytes';
      bytes: Uint8Array;
      name: string;
      size: number;
      absPath: string;
      machine: string;
    };

export function isHtmlFilename(name: string): boolean {
  return /\.html?$/i.test(name.trim());
}

export interface PastedImageSaveResult {
  path: string;
  machine: string;
  mime: string;
  bytes: number;
}

export interface ResolvedScopeRoot {
  scope: MissionFileScope;
  machine: string;
  rootPath: string;
  ensureExists?: boolean;
}

export function detectImageMimeBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function isMarkdownFilename(name: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(name);
}

export function inferLanguageFromFilename(name: string): string {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
  if (lower === 'makefile' || lower === 'gnumakefile') return 'makefile';
  if (lower === 'cargo.toml' || lower === 'pyproject.toml') return 'ini';
  if (lower === '.gitignore' || lower === '.dockerignore' || lower === '.env' || lower.startsWith('.env.')) {
    return 'ini';
  }
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1 || dotIdx === lower.length - 1) return 'plaintext';
  const ext = lower.slice(dotIdx + 1);
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'py':
    case 'pyi':
      return 'python';
    case 'rs':
      return 'rust';
    case 'go':
      return 'go';
    case 'c':
    case 'h':
      return 'c';
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
    case 'hh':
      return 'cpp';
    case 'java':
      return 'java';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
      return 'bash';
    case 'json':
    case 'jsonc':
    case 'jsonl':
      return 'json';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'toml':
    case 'ini':
    case 'cfg':
    case 'conf':
      return 'ini';
    case 'xml':
    case 'html':
    case 'htm':
    case 'svg':
      return 'xml';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'sql':
      return 'sql';
    case 'md':
    case 'markdown':
    case 'mdx':
      return 'markdown';
    case 'diff':
    case 'patch':
      return 'diff';
    case 'tex':
    case 'bib':
      return 'latex';
    default:
      return 'plaintext';
  }
}

export function looksLikeBinaryBytes(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, BINARY_SNIFF_BYTES);
  if (sampleLen === 0) return false;

  let suspiciousControls = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = bytes[i] ?? 0;
    if (b === 0x00) return true;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x0b) {
      suspiciousControls += 1;
    }
  }
  if (suspiciousControls / sampleLen > 0.15) return true;

  // Check UTF-8 validity ratio on the sample slice (ignoring up to 3 trailing bytes that may split a multibyte char)
  if (sampleLen >= 32) {
    const safeEnd = bytes.length > sampleLen ? Math.max(0, sampleLen - 3) : sampleLen;
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, safeEnd));
    let replacementCount = 0;
    for (let i = 0; i < decoded.length; i += 1) {
      if (decoded.charCodeAt(i) === 0xfffd) replacementCount += 1;
    }
    if (decoded.length > 0 && replacementCount / decoded.length > 0.1) {
      return true;
    }
  }

  return false;
}

export function normalizeExternalFilePath(raw: string): string {
  if (raw.includes('\0')) {
    throw new MissionFilesError('invalid_path', 'Path must not contain NUL bytes', { path: raw });
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new MissionFilesError('invalid_path', 'Missing external_path parameter', { path: raw });
  }
  if (!trimmed.startsWith('/') && !/^[a-z]:[\\/]/i.test(trimmed) && trimmed !== '~' && !trimmed.startsWith('~/')) {
    throw new MissionFilesError(
      'invalid_path',
      `External file path "${raw}" must be an absolute path or start with "~/"`,
      { path: raw },
    );
  }
  return trimmed;
}

export function normalizeRelativeSubpath(raw: string): string {
  if (raw.includes('\0')) {
    throw new MissionFilesError('invalid_path', 'Path must not contain NUL bytes', { path: raw });
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.' || trimmed === './') return '';
  if (/^[a-z]:/i.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.startsWith('~')) {
    throw new MissionFilesError(
      'invalid_path',
      `Path "${raw}" must be relative to the selected root`,
      { path: raw },
    );
  }

  const normalizedSlashes = trimmed.replace(/\\/g, '/');
  const rawSegments = normalizedSlashes.split('/');
  const out: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      throw new MissionFilesError(
        'invalid_path',
        `Path "${raw}" cannot escape the selected root directory`,
        { path: raw },
      );
    }
    out.push(seg);
  }
  return out.join('/');
}

function escapesRoot(rel: string): boolean {
  return rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel);
}

function isWithinRealRoot(realRoot: string, realTarget: string): boolean {
  const rel = relative(realRoot, realTarget);
  return rel === '' || !escapesRoot(rel);
}

function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

function sortEntries(entries: MissionFileEntry[]): MissionFileEntry[] {
  return [...entries].sort((a, b) => {
    const aIsDir = a.type === 'dir' || (a.type === 'symlink' && a.symlinkTargetKind === 'dir');
    const bIsDir = b.type === 'dir' || (b.type === 'symlink' && b.symlinkTargetKind === 'dir');
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function readBoundedBytesLocal(absPath: string, maxBytes: number): Uint8Array {
  const fd = openSync(absPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    let offset = 0;
    while (offset < maxBytes) {
      const n = readSync(fd, buf, offset, maxBytes - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return buf.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

const REMOTE_LIST_PYTHON = String.raw`
import json, os, sys

raw_root, rel, show_hidden_s, max_entries_s = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
show_hidden = show_hidden_s == "1"
max_entries = int(max_entries_s)

def fail(kind, msg, path=""):
    print(json.dumps({"ok": False, "kind": kind, "message": msg, "path": path}))
    sys.exit(0)

root_expanded = os.path.expanduser(raw_root)
if not os.path.exists(root_expanded):
    fail("not_found", f"Root directory not found: {raw_root}", raw_root)
if not os.path.isdir(root_expanded):
    fail("not_a_directory", f"Root path is not a directory: {raw_root}", raw_root)

try:
    real_root = os.path.realpath(root_expanded)
except OSError as e:
    fail("io", str(e), raw_root)

def within_root(p):
    try:
        return os.path.commonpath([real_root, p]) == real_root
    except ValueError:
        return False

target_raw = os.path.join(real_root, rel) if rel else real_root
try:
    lst = os.lstat(target_raw)
except FileNotFoundError:
    fail("not_found", f"Directory not found: {rel or '.'}", rel)
except PermissionError:
    fail("permission_denied", f"Permission denied: {rel or '.'}", rel)
except OSError as e:
    fail("io", str(e), rel)

if os.path.islink(target_raw):
    if not os.path.exists(target_raw):
        fail("broken_symlink", f"Broken symlink: {rel}", rel)
    real_target = os.path.realpath(target_raw)
    if not within_root(real_target):
        fail("symlink_outside_root", f"Symlink escapes root sandbox: {rel}", rel)
else:
    real_target = os.path.realpath(target_raw)
    if not within_root(real_target):
        fail("symlink_outside_root", f"Path escapes root sandbox: {rel}", rel)

if not os.path.isdir(real_target):
    fail("not_a_directory", f"Not a directory: {rel or '.'}", rel)

try:
    raw_entries = list(os.scandir(real_target))
except PermissionError:
    fail("permission_denied", f"Permission denied reading directory: {rel or '.'}", rel)
except OSError as e:
    fail("io", str(e), rel)

items = []
for ent in raw_entries:
    name = ent.name
    if not show_hidden and name.startswith("."):
        continue
    if name.startswith(".tmp."):
        continue
    entry_rel = f"{rel}/{name}" if rel else name
    full = os.path.join(real_target, name)
    try:
        st_l = os.lstat(full)
    except OSError:
        continue
    if os.path.islink(full):
        if not os.path.exists(full):
            items.append({
                "name": name,
                "path": entry_rel,
                "type": "symlink",
                "symlinkTargetKind": "broken",
                "size": 0,
                "mtimeMs": int(st_l.st_mtime * 1000),
                "readable": False,
            })
        else:
            r_ent = os.path.realpath(full)
            if not within_root(r_ent):
                items.append({
                    "name": name,
                    "path": entry_rel,
                    "type": "symlink",
                    "symlinkTargetKind": "outside_root",
                    "size": 0,
                    "mtimeMs": int(st_l.st_mtime * 1000),
                    "readable": False,
                })
            else:
                try:
                    st_t = os.stat(r_ent)
                    is_d = os.path.isdir(r_ent)
                    acc = os.access(r_ent, os.R_OK | os.X_OK) if is_d else os.access(r_ent, os.R_OK)
                    items.append({
                        "name": name,
                        "path": entry_rel,
                        "type": "symlink",
                        "symlinkTargetKind": "dir" if is_d else "file",
                        "size": 0 if is_d else int(st_t.st_size),
                        "mtimeMs": int(st_t.st_mtime * 1000),
                        "readable": bool(acc),
                    })
                except OSError:
                    items.append({
                        "name": name,
                        "path": entry_rel,
                        "type": "symlink",
                        "symlinkTargetKind": "broken",
                        "size": 0,
                        "mtimeMs": int(st_l.st_mtime * 1000),
                        "readable": False,
                    })
    elif os.path.isdir(full):
        acc = os.access(full, os.R_OK | os.X_OK)
        items.append({
            "name": name,
            "path": entry_rel,
            "type": "dir",
            "size": 0,
            "mtimeMs": int(st_l.st_mtime * 1000),
            "readable": bool(acc),
        })
    else:
        acc = os.access(full, os.R_OK)
        items.append({
            "name": name,
            "path": entry_rel,
            "type": "file",
            "size": int(st_l.st_size),
            "mtimeMs": int(st_l.st_mtime * 1000),
            "readable": bool(acc),
        })

def sort_key(it):
    is_dir = it["type"] == "dir" or (it["type"] == "symlink" and it.get("symlinkTargetKind") == "dir")
    return (0 if is_dir else 1, it["name"].lower(), it["name"])

items.sort(key=sort_key)
total_count = len(items)
truncated = total_count > max_entries
if truncated:
    items = items[:max_entries]

print(json.dumps({
    "ok": True,
    "rootPath": real_root,
    "path": rel,
    "entries": items,
    "truncated": truncated,
    "totalCount": total_count,
}))
`.trim();

const REMOTE_READ_PYTHON = String.raw`
import base64, json, os, stat as stat_mod, sys

raw_root, rel, max_text_s, max_image_s, mode = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
max_text = int(max_text_s)
max_image = int(max_image_s)

def fail(kind, msg, path=""):
    print(json.dumps({"ok": False, "kind": kind, "message": msg, "path": path}))
    sys.exit(0)

root_expanded = os.path.expanduser(raw_root)
if not os.path.isdir(root_expanded):
    fail("not_found", f"Root directory not found: {raw_root}", raw_root)

real_root = os.path.realpath(root_expanded)
def within_root(p):
    try:
        return os.path.commonpath([real_root, p]) == real_root
    except ValueError:
        return False

target_raw = os.path.join(real_root, rel) if rel else real_root
try:
    os.lstat(target_raw)
except FileNotFoundError:
    fail("not_found", f"File not found: {rel}", rel)
except PermissionError:
    fail("permission_denied", f"Permission denied: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

if os.path.islink(target_raw) and not os.path.exists(target_raw):
    fail("broken_symlink", f"Broken symlink: {rel}", rel)

real_target = os.path.realpath(target_raw)
if not within_root(real_target):
    fail("symlink_outside_root", f"Symlink escapes root sandbox: {rel}", rel)

if os.path.isdir(real_target):
    fail("is_a_directory", f"Target path is a directory: {rel}", rel)

try:
    st = os.stat(real_target)
except PermissionError:
    fail("permission_denied", f"Permission denied: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

if not stat_mod.S_ISREG(st.st_mode):
    fail("unsupported_media_type", f"Target is not a regular file: {rel}", rel)

size = int(st.st_size)
mtime_ms = int(st.st_mtime * 1000)

def detect_image_mime(b):
    if len(b) < 12:
        return None
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if b[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if b[:4] == b"GIF8":
        return "image/gif"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image/webp"
    return None

if mode == "image":
    if size > max_image:
        fail("payload_too_large", "Image exceeds size limit", rel)
    try:
        with open(real_target, "rb") as f:
            head = f.read(16)
            mime = detect_image_mime(head)
            if not mime:
                fail("unsupported_media_type", "File is not a supported image format", rel)
            rest = f.read(max_image - len(head) + 1)
            data = head + rest
            if len(data) > max_image:
                fail("payload_too_large", "Image exceeds size limit", rel)
    except PermissionError:
        fail("permission_denied", f"Permission denied reading image: {rel}", rel)
    except OSError as e:
        fail("io", str(e), rel)
    print(json.dumps({
        "ok": True,
        "absPath": real_target,
        "size": len(data),
        "mime": mime,
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }))
    sys.exit(0)

if mode == "document":
    if size > max_image:
        fail("payload_too_large", "Document exceeds size limit", rel)
    try:
        with open(real_target, "rb") as f:
            data = f.read(max_image + 1)
            if len(data) > max_image:
                fail("payload_too_large", "Document exceeds size limit", rel)
    except PermissionError:
        fail("permission_denied", f"Permission denied reading document: {rel}", rel)
    except OSError as e:
        fail("io", str(e), rel)
    if b"\x00" in data[:8192]:
        fail("unsupported_media_type", "File appears to be binary", rel)
    print(json.dumps({
        "ok": True,
        "absPath": real_target,
        "size": len(data),
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }))
    sys.exit(0)

if mode == "download":
    if size > max_image:
        fail("payload_too_large", "File exceeds download size limit", rel)
    try:
        with open(real_target, "rb") as f:
            data = f.read(max_image + 1)
            if len(data) > max_image:
                fail("payload_too_large", "File exceeds download size limit", rel)
    except PermissionError:
        fail("permission_denied", f"Permission denied reading file: {rel}", rel)
    except OSError as e:
        fail("io", str(e), rel)
    print(json.dumps({
        "ok": True,
        "absPath": real_target,
        "size": len(data),
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }))
    sys.exit(0)

head = b""
try:
    with open(real_target, "rb") as f:
        head = f.read(16)
except PermissionError:
    fail("permission_denied", f"Permission denied reading file: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

mime = detect_image_mime(head)
if mime:
    if size <= max_image:
        print(json.dumps({
            "ok": True,
            "status": "image",
            "absPath": real_target,
            "size": size,
            "mtimeMs": mtime_ms,
            "maxPreviewBytes": max_image,
        }))
    else:
        print(json.dumps({
            "ok": True,
            "status": "too_large",
            "absPath": real_target,
            "size": size,
            "mtimeMs": mtime_ms,
            "maxPreviewBytes": max_image,
        }))
    sys.exit(0)

if size > max_text:
    print(json.dumps({
        "ok": True,
        "status": "too_large",
        "absPath": real_target,
        "size": size,
        "mtimeMs": mtime_ms,
        "maxPreviewBytes": max_text,
    }))
    sys.exit(0)

try:
    with open(real_target, "rb") as f:
        data = f.read(max_text + 1)
except PermissionError:
    fail("permission_denied", f"Permission denied reading file: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

if len(data) > max_text:
    print(json.dumps({
        "ok": True,
        "status": "too_large",
        "absPath": real_target,
        "size": len(data),
        "mtimeMs": mtime_ms,
        "maxPreviewBytes": max_text,
    }))
    sys.exit(0)

print(json.dumps({
    "ok": True,
    "status": "bytes",
    "absPath": real_target,
    "size": len(data),
    "mtimeMs": mtime_ms,
    "maxPreviewBytes": max_text,
    "dataBase64": base64.b64encode(data).decode("ascii"),
}))
`.trim();

const REMOTE_SH_HELPERS = [
  'resolve_canonical() {',
  '  _p="$1"',
  '  if command -v realpath >/dev/null 2>&1; then',
  '    _rp=$(realpath -- "$_p" 2>/dev/null || realpath "$_p" 2>/dev/null) && [ -n "$_rp" ] && { printf "%s\\n" "$_rp"; return 0; }',
  '  fi',
  '  if command -v readlink >/dev/null 2>&1; then',
  '    _rl=$(readlink -f -- "$_p" 2>/dev/null || readlink -f "$_p" 2>/dev/null) && [ -n "$_rl" ] && { printf "%s\\n" "$_rl"; return 0; }',
  '    _cur="$_p"',
  '    _hops=0',
  '    while [ -L "$_cur" ] && [ "$_hops" -lt 20 ]; do',
  '      _link=$(readlink "$_cur" 2>/dev/null) || return 1',
  '      case "$_link" in',
  '        /*) _cur="$_link" ;;',
  '        *) _cur="$(dirname -- "$_cur")/$_link" ;;',
  '      esac',
  '      _hops=$((_hops + 1))',
  '    done',
  '    [ -L "$_cur" ] && return 1',
  '    if [ -d "$_cur" ]; then',
  '      (cd -- "$_cur" 2>/dev/null && pwd -P) && return 0',
  '    elif [ -e "$_cur" ]; then',
  '      _d=$(cd -- "$(dirname -- "$_cur")" 2>/dev/null && pwd -P) || return 1',
  '      printf "%s/%s\\n" "$_d" "$(basename -- "$_cur")"',
  '      return 0',
  '    fi',
  '    return 1',
  '  fi',
  '  if [ -L "$_p" ]; then return 1; fi',
  '  if [ -d "$_p" ]; then',
  '    (cd -- "$_p" 2>/dev/null && pwd -P) && return 0',
  '  elif [ -e "$_p" ]; then',
  '    _d=$(cd -- "$(dirname -- "$_p")" 2>/dev/null && pwd -P) || return 1',
  '    printf "%s/%s\\n" "$_d" "$(basename -- "$_p")"',
  '    return 0',
  '  fi',
  '  return 1',
  '}',
  'file_size_bytes() {',
  '  _f="$1"',
  '  _s=$(stat -c %s -- "$_f" 2>/dev/null || stat -f %z -- "$_f" 2>/dev/null || true)',
  '  if [ -z "$_s" ]; then',
  '    _s=$(ls -dn -- "$_f" 2>/dev/null | awk \'{print $5}\' 2>/dev/null || echo 0)',
  '  fi',
  '  case "$_s" in ""|*[!0-9]*) echo 0 ;; *) printf "%s\\n" "$_s" ;; esac',
  '}',
].join('\n');

/** POSIX sh fallback for remote hosts without python3 (fail-closed symlink sandbox). */
const REMOTE_LIST_SH_FALLBACK = [
  REMOTE_SH_HELPERS,
  'RAW_ROOT="$1"; REL="$2"; HIDDEN="$3"; MAX="$4"',
  'case "$RAW_ROOT" in "~") RAW_ROOT="$HOME";; "~/"*) RAW_ROOT="$HOME/$(printf %s "$RAW_ROOT" | cut -c3-)";; esac',
  'if [ ! -e "$RAW_ROOT" ]; then echo "---ERR---"; echo "not_found"; echo "Root directory not found"; exit 0; fi',
  'if [ ! -d "$RAW_ROOT" ]; then echo "---ERR---"; echo "not_a_directory"; echo "Root path is not a directory"; exit 0; fi',
  'REAL_ROOT=$(cd -- "$RAW_ROOT" 2>/dev/null && pwd -P) || { echo "---ERR---"; echo "permission_denied"; echo "Cannot enter root directory"; exit 0; }',
  'TARGET="$REAL_ROOT"',
  'if [ -n "$REL" ]; then TARGET="$REAL_ROOT/$REL"; fi',
  'if [ -L "$TARGET" ] && [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "broken_symlink"; echo "Broken symlink"; exit 0; fi',
  'if [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "not_found"; echo "Directory not found"; exit 0; fi',
  'if [ ! -d "$TARGET" ]; then echo "---ERR---"; echo "not_a_directory"; echo "Target is not a directory"; exit 0; fi',
  'REAL_TARGET=$(cd -- "$TARGET" 2>/dev/null && pwd -P) || { echo "---ERR---"; echo "permission_denied"; echo "Permission denied"; exit 0; }',
  'case "$REAL_TARGET" in "$REAL_ROOT"|"$REAL_ROOT"/*) ;; *) echo "---ERR---"; echo "symlink_outside_root"; echo "Path escapes root sandbox"; exit 0;; esac',
  'if [ ! -r "$REAL_TARGET" ]; then echo "---ERR---"; echo "permission_denied"; echo "Permission denied"; exit 0; fi',
  'printf "ROOT\\t%s\\n" "$REAL_ROOT"',
  'cd -- "$REAL_TARGET" || exit 1',
  'for entry in * .*; do',
  '  [ "$entry" = "." ] || [ "$entry" = ".." ] && continue',
  '  [ ! -e "$entry" ] && [ ! -L "$entry" ] && continue',
  '  [ "$HIDDEN" != "1" ] && case "$entry" in .*) continue;; esac',
  '  case "$entry" in .tmp.*) continue;; esac',
  '  FULL="$REAL_TARGET/$entry"',
  '  if [ -L "$FULL" ]; then',
  '    if [ ! -e "$FULL" ]; then printf "L\\tbroken\\t0\\t0\\t%s\\n" "$entry"; continue; fi',
  '    RT=$(resolve_canonical "$FULL" 2>/dev/null || true)',
  '    case "$RT" in',
  '      "$REAL_ROOT"|"$REAL_ROOT"/*)',
  '        if [ -d "$RT" ]; then',
  '          acc=0; [ -r "$RT" ] && [ -x "$RT" ] && acc=1',
  '          printf "L\\tdir\\t0\\t%s\\t%s\\n" "$acc" "$entry"',
  '        elif [ -f "$RT" ]; then',
  '          acc=0; [ -r "$RT" ] && acc=1',
  '          sz=$(file_size_bytes "$RT")',
  '          printf "L\\tfile\\t%s\\t%s\\t%s\\n" "$sz" "$acc" "$entry"',
  '        else',
  '          printf "L\\tfile\\t0\\t0\\t%s\\n" "$entry"',
  '        fi',
  '        ;;',
  '      *)',
  '        printf "L\\toutside_root\\t0\\t0\\t%s\\n" "$entry"',
  '        ;;',
  '    esac',
  '  elif [ -d "$FULL" ]; then',
  '    acc=0; [ -r "$FULL" ] && [ -x "$FULL" ] && acc=1',
  '    printf "D\\t-\\t0\\t%s\\t%s\\n" "$acc" "$entry"',
  '  elif [ -f "$FULL" ]; then',
  '    acc=0; [ -r "$FULL" ] && acc=1',
  '    sz=$(file_size_bytes "$FULL")',
  '    printf "F\\t-\\t%s\\t%s\\t%s\\n" "$sz" "$acc" "$entry"',
  '  else',
  '    printf "F\\t-\\t0\\t0\\t%s\\n" "$entry"',
  '  fi',
  'done',
].join('\n');

const REMOTE_READ_SH_FALLBACK = [
  REMOTE_SH_HELPERS,
  'RAW_ROOT="$1"; REL="$2"; MAX_TEXT="$3"; MAX_IMG="$4"; MODE="$5"',
  'case "$RAW_ROOT" in "~") RAW_ROOT="$HOME";; "~/"*) RAW_ROOT="$HOME/$(printf %s "$RAW_ROOT" | cut -c3-)";; esac',
  'REAL_ROOT=$(cd -- "$RAW_ROOT" 2>/dev/null && pwd -P) || { echo "---ERR---"; echo "not_found"; echo "Root not found"; exit 0; }',
  'TARGET="$REAL_ROOT/$REL"',
  'if [ -L "$TARGET" ] && [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "broken_symlink"; echo "Broken symlink"; exit 0; fi',
  'if [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "not_found"; echo "File not found"; exit 0; fi',
  'if [ -d "$TARGET" ]; then echo "---ERR---"; echo "is_a_directory"; echo "Target is a directory"; exit 0; fi',
  'ABS=$(resolve_canonical "$TARGET" 2>/dev/null || true)',
  'case "$ABS" in "$REAL_ROOT"/*) ;; *) echo "---ERR---"; echo "symlink_outside_root"; echo "Path escapes root sandbox"; exit 0;; esac',
  'if [ ! -f "$ABS" ]; then echo "---ERR---"; echo "unsupported_media_type"; echo "Target is not a regular file"; exit 0; fi',
  'if [ ! -r "$ABS" ]; then echo "---ERR---"; echo "permission_denied"; echo "Permission denied"; exit 0; fi',
  'SZ=$(file_size_bytes "$ABS")',
  'if [ "$MODE" = "image" ] || [ "$MODE" = "document" ] || [ "$MODE" = "download" ]; then',
  '  if [ "$SZ" -gt "$MAX_IMG" ]; then echo "---ERR---"; echo "payload_too_large"; echo "File exceeds limit"; exit 0; fi',
  '  printf "OK\\t%s\\t%s\\n" "$ABS" "$SZ"',
  '  echo "---B64---"',
  '  base64 < "$ABS" | tr -d "\\r\\n"',
  '  exit 0',
  'fi',
  'if [ "$SZ" -gt "$MAX_TEXT" ]; then',
  '  if [ "$SZ" -le "$MAX_IMG" ]; then',
  '    HEAD_B64=$(dd if="$ABS" bs=16 count=1 2>/dev/null | base64 | tr -d "\\r\\n")',
  '    printf "HEAD\\t%s\\t%s\\t%s\\n" "$ABS" "$SZ" "$HEAD_B64"',
  '  else',
  '    printf "LARGE\\t%s\\t%s\\n" "$ABS" "$SZ"',
  '  fi',
  '  exit 0',
  'fi',
  'printf "OK\\t%s\\t%s\\n" "$ABS" "$SZ"',
  'echo "---B64---"',
  'base64 < "$ABS" | tr -d "\\r\\n"',
].join('\n');

const REMOTE_READ_EXTERNAL_PYTHON = String.raw`
import base64, json, os, stat as stat_mod, sys

raw_path, max_text_s, max_image_s, mode = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
max_text = int(max_text_s)
max_image = int(max_image_s)

def fail(kind, msg, path=""):
    print(json.dumps({"ok": False, "kind": kind, "message": msg, "path": path}))
    sys.exit(0)

expanded = os.path.expanduser(raw_path)
if not os.path.isabs(expanded):
    fail("invalid_path", f"External path must be absolute: {raw_path}", raw_path)

try:
    os.lstat(expanded)
except FileNotFoundError:
    fail("not_found", f"File not found: {raw_path}", raw_path)
except PermissionError:
    fail("permission_denied", f"Permission denied: {raw_path}", raw_path)
except OSError as e:
    fail("io", str(e), raw_path)

if os.path.islink(expanded) and not os.path.exists(expanded):
    fail("broken_symlink", f"Broken symlink: {raw_path}", raw_path)

real_target = os.path.realpath(expanded)
if os.path.isdir(real_target):
    fail("is_a_directory", f"Target path is a directory: {raw_path}", raw_path)

try:
    st = os.stat(real_target)
except PermissionError:
    fail("permission_denied", f"Permission denied: {raw_path}", raw_path)
except OSError as e:
    fail("io", str(e), raw_path)

if not stat_mod.S_ISREG(st.st_mode):
    fail("unsupported_media_type", f"Target is not a regular file: {raw_path}", raw_path)

size = int(st.st_size)
mtime_ms = int(st.st_mtime * 1000)

def detect_image_mime(b):
    if len(b) < 12:
        return None
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if b[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if b[:4] == b"GIF8":
        return "image/gif"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image/webp"
    return None

if mode == "image":
    if size > max_image:
        fail("payload_too_large", "Image exceeds size limit", raw_path)
    try:
        with open(real_target, "rb") as f:
            head = f.read(16)
            mime = detect_image_mime(head)
            if not mime:
                fail("unsupported_media_type", "File is not a supported image format", raw_path)
            rest = f.read(max_image - len(head) + 1)
            data = head + rest
            if len(data) > max_image:
                fail("payload_too_large", "Image exceeds size limit", raw_path)
    except PermissionError:
        fail("permission_denied", f"Permission denied reading image: {raw_path}", raw_path)
    except OSError as e:
        fail("io", str(e), raw_path)
    print(json.dumps({
        "ok": True,
        "absPath": real_target,
        "size": len(data),
        "mime": mime,
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }))
    sys.exit(0)

if mode == "document":
    if size > max_image:
        fail("payload_too_large", "Document exceeds size limit", raw_path)
    try:
        with open(real_target, "rb") as f:
            data = f.read(max_image + 1)
            if len(data) > max_image:
                fail("payload_too_large", "Document exceeds size limit", raw_path)
    except PermissionError:
        fail("permission_denied", f"Permission denied reading document: {raw_path}", raw_path)
    except OSError as e:
        fail("io", str(e), raw_path)
    if b"\x00" in data[:8192]:
        fail("unsupported_media_type", "File appears to be binary", raw_path)
    print(json.dumps({
        "ok": True,
        "absPath": real_target,
        "size": len(data),
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }))
    sys.exit(0)

if mode == "download":
    if size > max_image:
        fail("payload_too_large", "File exceeds download size limit", raw_path)
    try:
        with open(real_target, "rb") as f:
            data = f.read(max_image + 1)
            if len(data) > max_image:
                fail("payload_too_large", "File exceeds download size limit", raw_path)
    except PermissionError:
        fail("permission_denied", f"Permission denied reading file: {raw_path}", raw_path)
    except OSError as e:
        fail("io", str(e), raw_path)
    print(json.dumps({
        "ok": True,
        "absPath": real_target,
        "size": len(data),
        "dataBase64": base64.b64encode(data).decode("ascii"),
    }))
    sys.exit(0)

try:
    with open(real_target, "rb") as f:
        head = f.read(16)
except PermissionError:
    fail("permission_denied", f"Permission denied reading file: {raw_path}", raw_path)
except OSError as e:
    fail("io", str(e), raw_path)

mime = detect_image_mime(head)
if mime:
    print(json.dumps({
        "ok": True,
        "status": "image" if size <= max_image else "too_large",
        "absPath": real_target,
        "size": size,
        "mtimeMs": mtime_ms,
        "maxPreviewBytes": max_image,
    }))
    sys.exit(0)

if size > max_text:
    print(json.dumps({
        "ok": True,
        "status": "too_large",
        "absPath": real_target,
        "size": size,
        "mtimeMs": mtime_ms,
        "maxPreviewBytes": max_text,
    }))
    sys.exit(0)

try:
    with open(real_target, "rb") as f:
        data = f.read(max_text + 1)
except PermissionError:
    fail("permission_denied", f"Permission denied reading file: {raw_path}", raw_path)
except OSError as e:
    fail("io", str(e), raw_path)

if len(data) > max_text:
    print(json.dumps({
        "ok": True,
        "status": "too_large",
        "absPath": real_target,
        "size": len(data),
        "mtimeMs": mtime_ms,
        "maxPreviewBytes": max_text,
    }))
    sys.exit(0)

print(json.dumps({
    "ok": True,
    "status": "bytes",
    "absPath": real_target,
    "size": len(data),
    "mtimeMs": mtime_ms,
    "maxPreviewBytes": max_text,
    "dataBase64": base64.b64encode(data).decode("ascii"),
}))
`.trim();

const REMOTE_READ_EXTERNAL_SH_FALLBACK = [
  REMOTE_SH_HELPERS,
  'RAW_PATH="$1"; MAX_TEXT="$2"; MAX_IMG="$3"; MODE="$4"',
  'case "$RAW_PATH" in "~") TARGET="$HOME";; "~/"*) TARGET="$HOME/$(printf %s "$RAW_PATH" | cut -c3-)";; /*) TARGET="$RAW_PATH";; *) echo "---ERR---"; echo "invalid_path"; echo "External path must be absolute"; exit 0;; esac',
  'if [ -L "$TARGET" ] && [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "broken_symlink"; echo "Broken symlink"; exit 0; fi',
  'if [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "not_found"; echo "File not found"; exit 0; fi',
  'if [ -d "$TARGET" ]; then echo "---ERR---"; echo "is_a_directory"; echo "Target is a directory"; exit 0; fi',
  'ABS=$(resolve_canonical "$TARGET" 2>/dev/null || printf "%s" "$TARGET")',
  'if [ ! -f "$ABS" ]; then echo "---ERR---"; echo "unsupported_media_type"; echo "Target is not a regular file"; exit 0; fi',
  'if [ ! -r "$ABS" ]; then echo "---ERR---"; echo "permission_denied"; echo "Permission denied"; exit 0; fi',
  'SZ=$(file_size_bytes "$ABS")',
  'if [ "$MODE" = "image" ] || [ "$MODE" = "document" ] || [ "$MODE" = "download" ]; then',
  '  if [ "$SZ" -gt "$MAX_IMG" ]; then echo "---ERR---"; echo "payload_too_large"; echo "File exceeds limit"; exit 0; fi',
  '  printf "OK\\t%s\\t%s\\n" "$ABS" "$SZ"',
  '  echo "---B64---"',
  '  base64 < "$ABS" | tr -d "\\r\\n"',
  '  exit 0',
  'fi',
  'if [ "$SZ" -gt "$MAX_TEXT" ]; then',
  '  if [ "$SZ" -le "$MAX_IMG" ]; then',
  '    HEAD_B64=$(dd if="$ABS" bs=16 count=1 2>/dev/null | base64 | tr -d "\\r\\n")',
  '    printf "HEAD\\t%s\\t%s\\t%s\\n" "$ABS" "$SZ" "$HEAD_B64"',
  '  else',
  '    printf "LARGE\\t%s\\t%s\\n" "$ABS" "$SZ"',
  '  fi',
  '  exit 0',
  'fi',
  'printf "OK\\t%s\\t%s\\n" "$ABS" "$SZ"',
  'echo "---B64---"',
  'base64 < "$ABS" | tr -d "\\r\\n"',
].join('\n');

const REMOTE_WRITE_PREPARE_PYTHON = String.raw`
import json, os, stat as stat_mod, sys

raw_root, rel, expected_mtime_s, force_s, staging_suffix = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
force = force_s == "1"

def fail(kind, msg, path="", meta=None):
    out = {"ok": False, "kind": kind, "message": msg, "path": path}
    if meta:
        out["meta"] = meta
    print(json.dumps(out))
    sys.exit(0)

root_expanded = os.path.expanduser(raw_root)
if not os.path.isdir(root_expanded):
    fail("not_found", f"Root directory not found: {raw_root}", raw_root)

real_root = os.path.realpath(root_expanded)
def within_root(p):
    try:
        return os.path.commonpath([real_root, p]) == real_root
    except ValueError:
        return False

target_raw = os.path.join(real_root, rel) if rel else real_root
try:
    os.lstat(target_raw)
except FileNotFoundError:
    fail("not_found", f"File not found: {rel}", rel)
except PermissionError:
    fail("permission_denied", f"Permission denied: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

if os.path.islink(target_raw) and not os.path.exists(target_raw):
    fail("broken_symlink", f"Broken symlink: {rel}", rel)

real_target = os.path.realpath(target_raw)
if not within_root(real_target):
    fail("symlink_outside_root", f"Symlink escapes root sandbox: {rel}", rel)

if os.path.isdir(real_target):
    fail("is_a_directory", f"Target path is a directory: {rel}", rel)

try:
    st = os.stat(real_target)
except PermissionError:
    fail("permission_denied", f"Permission denied: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

if not stat_mod.S_ISREG(st.st_mode):
    fail("unsupported_media_type", f"Target is not a regular file: {rel}", rel)

if not os.access(real_target, os.W_OK):
    fail("permission_denied", f"File is not writable: {rel}", rel)

mtime_ms = int(round(st.st_mtime * 1000))
size = int(st.st_size)

if expected_mtime_s and not force:
    try:
        expected_mtime = int(round(float(expected_mtime_s)))
    except ValueError:
        expected_mtime = -1
    if expected_mtime >= 0 and abs(mtime_ms - expected_mtime) > 2:
        fail("conflict", "File was modified on disk externally", rel, {"mtimeMs": mtime_ms, "size": size})

parent_dir = os.path.dirname(real_target)
if not os.access(parent_dir, os.W_OK):
    fail("permission_denied", f"Parent directory is not writable: {rel}", rel)

staging_path = os.path.join(parent_dir, f".tmp.muho-edit-{staging_suffix}")
print(json.dumps({
    "ok": True,
    "realTarget": real_target,
    "stagingPath": staging_path,
    "mode": stat_mod.S_IMODE(st.st_mode),
    "mtimeMs": mtime_ms,
    "size": size,
}))
`.trim();

const REMOTE_WRITE_COMMIT_PYTHON = String.raw`
import json, os, stat as stat_mod, sys

raw_root, rel, staging_path, expected_bytes_s, mode_s, expected_mtime_s, force_s = (
    sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], sys.argv[7]
)
expected_bytes = int(expected_bytes_s)
mode = int(mode_s) & 0o777
force = force_s == "1"

def cleanup_staging():
    try:
        if staging_path and os.path.exists(staging_path):
            os.unlink(staging_path)
    except OSError:
        pass

def fail(kind, msg, path="", meta=None):
    cleanup_staging()
    out = {"ok": False, "kind": kind, "message": msg, "path": path}
    if meta:
        out["meta"] = meta
    print(json.dumps(out))
    sys.exit(0)

root_expanded = os.path.expanduser(raw_root)
if not os.path.isdir(root_expanded):
    fail("not_found", f"Root directory not found: {raw_root}", raw_root)

real_root = os.path.realpath(root_expanded)
def within_root(p):
    try:
        return os.path.commonpath([real_root, p]) == real_root
    except ValueError:
        return False

target_raw = os.path.join(real_root, rel) if rel else real_root
if os.path.islink(target_raw) and not os.path.exists(target_raw):
    fail("broken_symlink", f"Broken symlink: {rel}", rel)

real_target = os.path.realpath(target_raw)
if not within_root(real_target):
    fail("symlink_outside_root", f"Symlink escapes root sandbox: {rel}", rel)

try:
    st = os.stat(real_target)
except FileNotFoundError:
    fail("not_found", f"File not found: {rel}", rel)
except PermissionError:
    fail("permission_denied", f"Permission denied: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

if not stat_mod.S_ISREG(st.st_mode):
    fail("unsupported_media_type", f"Target is not a regular file: {rel}", rel)

mtime_ms = int(round(st.st_mtime * 1000))
size = int(st.st_size)

if expected_mtime_s and not force:
    try:
        expected_mtime = int(round(float(expected_mtime_s)))
    except ValueError:
        expected_mtime = -1
    if expected_mtime >= 0 and abs(mtime_ms - expected_mtime) > 2:
        fail("conflict", "File was modified on disk externally", rel, {"mtimeMs": mtime_ms, "size": size})

try:
    st_stage = os.stat(staging_path)
except OSError as e:
    fail("io", f"Staging file missing: {e}", rel)

if int(st_stage.st_size) != expected_bytes:
    fail("io", f"Staged byte length mismatch ({st_stage.st_size} != {expected_bytes})", rel)

try:
    os.chmod(staging_path, mode)
except OSError:
    pass

try:
    os.replace(staging_path, real_target)
except PermissionError:
    fail("permission_denied", f"Permission denied replacing file: {rel}", rel)
except OSError as e:
    fail("io", str(e), rel)

try:
    st_after = os.stat(real_target)
    after_size = int(st_after.st_size)
    after_mtime_ms = int(round(st_after.st_mtime * 1000))
except OSError:
    after_size = expected_bytes
    after_mtime_ms = 0

print(json.dumps({
    "ok": True,
    "absPath": real_target,
    "size": after_size,
    "mtimeMs": after_mtime_ms,
}))
`.trim();

const REMOTE_WRITE_PREPARE_SH_FALLBACK = [
  REMOTE_SH_HELPERS,
  'RAW_ROOT="$1"; REL="$2"; EXPECTED_MTIME="$3"; FORCE="$4"; SUFFIX="$5"',
  'case "$RAW_ROOT" in "~") RAW_ROOT="$HOME";; "~/"*) RAW_ROOT="$HOME/$(printf %s "$RAW_ROOT" | cut -c3-)";; esac',
  'REAL_ROOT=$(cd -- "$RAW_ROOT" 2>/dev/null && pwd -P) || { echo "---ERR---"; echo "not_found"; echo "Root not found"; exit 0; }',
  'TARGET="$REAL_ROOT/$REL"',
  'if [ -L "$TARGET" ] && [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "broken_symlink"; echo "Broken symlink"; exit 0; fi',
  'if [ ! -e "$TARGET" ]; then echo "---ERR---"; echo "not_found"; echo "File not found"; exit 0; fi',
  'if [ -d "$TARGET" ]; then echo "---ERR---"; echo "is_a_directory"; echo "Target is a directory"; exit 0; fi',
  'ABS=$(resolve_canonical "$TARGET" 2>/dev/null || true)',
  'case "$ABS" in "$REAL_ROOT"/*) ;; *) echo "---ERR---"; echo "symlink_outside_root"; echo "Path escapes root sandbox"; exit 0;; esac',
  'if [ ! -f "$ABS" ]; then echo "---ERR---"; echo "unsupported_media_type"; echo "Target is not a regular file"; exit 0; fi',
  'if [ ! -w "$ABS" ]; then echo "---ERR---"; echo "permission_denied"; echo "File is not writable"; exit 0; fi',
  'PDIR=$(dirname -- "$ABS")',
  'if [ ! -w "$PDIR" ]; then echo "---ERR---"; echo "permission_denied"; echo "Directory is not writable"; exit 0; fi',
  'STAGING="$PDIR/.tmp.muho-edit-$SUFFIX"',
  'printf "OK\\t%s\\t%s\\t0\\n" "$ABS" "$STAGING"',
].join('\n');

const REMOTE_WRITE_COMMIT_SH_FALLBACK = [
  REMOTE_SH_HELPERS,
  'RAW_ROOT="$1"; REL="$2"; STAGING="$3"; EXPECTED_BYTES="$4"',
  'case "$RAW_ROOT" in "~") RAW_ROOT="$HOME";; "~/"*) RAW_ROOT="$HOME/$(printf %s "$RAW_ROOT" | cut -c3-)";; esac',
  'REAL_ROOT=$(cd -- "$RAW_ROOT" 2>/dev/null && pwd -P) || { rm -f -- "$STAGING" 2>/dev/null; echo "---ERR---"; echo "not_found"; echo "Root not found"; exit 0; }',
  'TARGET="$REAL_ROOT/$REL"',
  'ABS=$(resolve_canonical "$TARGET" 2>/dev/null || true)',
  'case "$ABS" in "$REAL_ROOT"/*) ;; *) rm -f -- "$STAGING" 2>/dev/null; echo "---ERR---"; echo "symlink_outside_root"; echo "Path escapes root sandbox"; exit 0;; esac',
  'if [ ! -f "$ABS" ]; then rm -f -- "$STAGING" 2>/dev/null; echo "---ERR---"; echo "unsupported_media_type"; echo "Target is not a regular file"; exit 0; fi',
  'SZ=$(file_size_bytes "$STAGING")',
  'if [ "$SZ" != "$EXPECTED_BYTES" ]; then rm -f -- "$STAGING" 2>/dev/null; echo "---ERR---"; echo "io"; echo "Staged byte length mismatch"; exit 0; fi',
  'mv -f -- "$STAGING" "$ABS" || { rm -f -- "$STAGING" 2>/dev/null; echo "---ERR---"; echo "permission_denied"; echo "Permission denied replacing file"; exit 0; }',
  'printf "OK\\t%s\\t%s\\t0\\n" "$ABS" "$SZ"',
].join('\n');

function wrapRemoteScript(pythonBody: string, shFallback: string): string {
  return [
    'if command -v python3 >/dev/null 2>&1; then',
    `  python3 -c ${shellSingleQuote(pythonBody)} "$@"`,
    'else',
    '  echo "---SH-FALLBACK---"',
    shFallback,
    'fi',
  ].join('\n');
}

function shellSingleQuote(text: string): string {
  return `'${text.replace(/'/g, `'"'"'`)}'`;
}

/**
 * Sandboxed, read-only Mission Files Service (ADR-0012).
 *
 * Strictly locks all list/read/raw-image operations inside the authoritative
 * root directory of a Mission's Node workspace (`effectivePath ?? path`) or
 * `shared/` directory across both local and remote Execution Machines.
 */
export class MissionFilesService {
  private readonly hc: HcClient;

  constructor(hc: HcClient, private readonly serverHome?: string) {
    this.hc = hc;
  }

  private checkCredentialPath(realTarget: string) {
    if (!this.serverHome) return;
    const protectedFiles = [
      'feishu.json',
      'auth.json',
      'daemon.json',
      'openviking.json',
      'overleaf/credentials.json',
      'server-credentials.json',
      'servers.yaml',
      'muho.db',
      'muho.db-wal',
      'muho.db-shm',
    ];
    for (const fileName of protectedFiles) {
      const candidate = join(this.serverHome, fileName);
      try {
        if (existsSync(candidate) && realpathSync(candidate) === realTarget) {
          throw new MissionFilesError('permission_denied', '无法预览 Server 凭据文件');
        }
      } catch (err) {
        if (err instanceof MissionFilesError) throw err;
      }
    }
  }

  async listDirectory(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath?: string;
    showHidden?: boolean;
  }): Promise<MissionFileListResponse> {
    const normRel = normalizeRelativeSubpath(options.relPath ?? '');
    const showHidden = Boolean(options.showHidden);
    const { scope, machine, rootPath, ensureExists } = options.resolvedRoot;

    if (machine === 'local') {
      return this.listLocal({
        scope,
        rootPath,
        relPath: normRel,
        showHidden,
        ensureExists,
      });
    }

    return this.listRemote({
      scope,
      machine,
      rootPath,
      relPath: normRel,
      showHidden,
    });
  }

  async readFile(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
  }): Promise<MissionFileReadResponse> {
    const res = await this.readFileCached(options);
    if (res.notModified) {
      throw new MissionFilesError('io', 'Unexpected 304 without If-None-Match');
    }
    return res.data;
  }

  async readFileCached(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
    ifNoneMatch?: string;
  }): Promise<MissionFileCachedReadResult> {
    const normRel = normalizeRelativeSubpath(options.relPath);
    if (!normRel) {
      throw new MissionFilesError('is_a_directory', 'Cannot read root directory as a file', {
        path: '',
      });
    }
    const { scope, machine, rootPath, ensureExists } = options.resolvedRoot;

    if (machine === 'local') {
      return this.readLocalCached({
        scope,
        rootPath,
        relPath: normRel,
        ensureExists,
        ifNoneMatch: options.ifNoneMatch,
      });
    }

    const data = await this.readRemote({
      scope,
      machine,
      rootPath,
      relPath: normRel,
    });
    const etag = buildFileMetaEtag({
      size: data.size,
      mtimeMs: data.mtimeMs,
      status: data.status,
    });
    if (etag && etagMatches(options.ifNoneMatch, etag)) {
      return { notModified: true, etag };
    }
    return { notModified: false, data, etag };
  }

  /**
   * Atomically updates an existing regular UTF-8 text file inside the Mission sandbox
   * (Node workspace or `shared/`). Never creates arbitrary files, never traverses external
   * symlinks, never touches Server credential files or `shared/.messages/`, and enforces
   * optimistic concurrency via `expectedMtimeMs` unless `force` is explicitly set.
   */
  async writeFile(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
    content: string;
    expectedMtimeMs?: number;
    force?: boolean;
  }): Promise<MissionFileWriteResponse> {
    const normRel = normalizeRelativeSubpath(options.relPath);
    if (!normRel) {
      throw new MissionFilesError('is_a_directory', '不能直接写入根目录', {
        path: '',
      });
    }
    if (typeof options.content !== 'string') {
      throw new MissionFilesError('invalid_path', '文件内容必须是文本字符串', {
        path: normRel,
      });
    }
    if (options.content.includes('\0')) {
      throw new MissionFilesError('unsupported_media_type', '文本编辑器不支持写入包含空字节（NUL）的内容', {
        path: normRel,
      });
    }

    const bytes = Buffer.from(options.content, 'utf8');
    if (bytes.length > MAX_EDIT_TEXT_BYTES) {
      throw new MissionFilesError(
        'payload_too_large',
        `文件内容超过在线编辑上限（${Math.round(MAX_EDIT_TEXT_BYTES / 1024)} KiB）`,
        { path: normRel },
      );
    }

    const { scope, machine, rootPath, ensureExists } = options.resolvedRoot;
    if (scope === 'shared' && (normRel === '.messages' || normRel.startsWith('.messages/'))) {
      throw new MissionFilesError('permission_denied', '不允许直接编辑内部消息队列文件', {
        path: normRel,
      });
    }

    if (machine === 'local') {
      return this.writeLocal({
        scope,
        rootPath,
        relPath: normRel,
        content: options.content,
        bytes,
        ensureExists,
        expectedMtimeMs: options.expectedMtimeMs,
        force: Boolean(options.force),
      });
    }

    return this.writeRemote({
      scope,
      machine,
      rootPath,
      relPath: normRel,
      content: options.content,
      bytes,
      expectedMtimeMs: options.expectedMtimeMs,
      force: Boolean(options.force),
    });
  }

  async readRawImage(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
  }): Promise<MissionFileRawImageResult> {
    const normRel = normalizeRelativeSubpath(options.relPath);
    if (!normRel) {
      throw new MissionFilesError('is_a_directory', 'Cannot read root directory as an image', {
        path: '',
      });
    }
    const { machine, rootPath, ensureExists } = options.resolvedRoot;

    if (machine === 'local') {
      return this.readRawImageLocal({ rootPath, relPath: normRel, ensureExists });
    }

    return this.readRawImageRemote({ machine, rootPath, relPath: normRel });
  }

  /**
   * Single-file read-only preview for an explicit external absolute / `~/` path referenced by an
   * Agent in terminal output (e.g. `/tmp/report.md`, `~/.gemini/.../plan.md`).
   * Strictly single-file read only — directory listing remains locked to the Mission sandbox.
   */
  async readExternalFile(options: {
    scope: MissionFileScope;
    machine: string;
    externalPath: string;
  }): Promise<MissionFileReadResponse> {
    const res = await this.readExternalFileCached(options);
    if (res.notModified) {
      throw new MissionFilesError('io', 'Unexpected 304 without If-None-Match');
    }
    return res.data;
  }

  async readExternalFileCached(options: {
    scope: MissionFileScope;
    machine: string;
    externalPath: string;
    ifNoneMatch?: string;
  }): Promise<MissionFileCachedReadResult> {
    const normExt = normalizeExternalFilePath(options.externalPath);
    if (options.machine === 'local') {
      return this.readExternalLocalCached({
        scope: options.scope,
        externalPath: normExt,
        ifNoneMatch: options.ifNoneMatch,
      });
    }
    const data = await this.readExternalRemote({
      scope: options.scope,
      machine: options.machine,
      externalPath: normExt,
    });
    const etag = buildFileMetaEtag({
      size: data.size,
      mtimeMs: data.mtimeMs,
      status: data.status,
    });
    if (etag && etagMatches(options.ifNoneMatch, etag)) {
      return { notModified: true, etag };
    }
    return { notModified: false, data, etag };
  }

  async readExternalRawImage(options: {
    machine: string;
    externalPath: string;
  }): Promise<MissionFileRawImageResult> {
    const normExt = normalizeExternalFilePath(options.externalPath);
    if (options.machine === 'local') {
      return this.readExternalRawImageLocal(normExt);
    }
    return this.readExternalRawImageRemote(options.machine, normExt);
  }

  async readRawHtml(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
  }): Promise<MissionFileRawHtmlResult> {
    const normRel = normalizeRelativeSubpath(options.relPath);
    if (!normRel) {
      throw new MissionFilesError('is_a_directory', 'Cannot read root directory as HTML', {
        path: '',
      });
    }
    if (!isHtmlFilename(basename(normRel))) {
      throw new MissionFilesError('unsupported_media_type', '仅支持预览 .html / .htm 文件', {
        path: normRel,
      });
    }
    const { content, ...metadata } = await this.readDocument(options.resolvedRoot, normRel);
    return { ...metadata, html: content };
  }

  async readExternalRawHtml(options: {
    machine: string;
    externalPath: string;
  }): Promise<MissionFileRawHtmlResult> {
    const normExt = normalizeExternalFilePath(options.externalPath);
    if (!isHtmlFilename(basename(normExt))) {
      throw new MissionFilesError('unsupported_media_type', '仅支持预览 .html / .htm 文件', {
        path: normExt,
      });
    }
    const { content, ...metadata } = await this.readExternalDocument(options.machine, normExt);
    return { ...metadata, html: content };
  }

  async readExcalidraw(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
    externalPath?: string;
  }): Promise<RawDocument> {
    const path = options.externalPath
      ? normalizeExternalFilePath(options.externalPath)
      : normalizeRelativeSubpath(options.relPath);
    if (!/\.excalidraw(?:\.json)?$/i.test(path)) {
      throw new MissionFilesError('unsupported_media_type', '请选择 Excalidraw 图纸', { path });
    }
    const doc = options.externalPath
      ? await this.readExternalDocument(options.resolvedRoot.machine, path)
      : await this.readDocument(options.resolvedRoot, path);
    let scene;
    try {
      scene = JSON.parse(doc.content);
    } catch {
      throw new MissionFilesError('unsupported_media_type', '图纸不是有效的 JSON 文件', { path });
    }
    if (scene?.type !== 'excalidraw' || !Array.isArray(scene.elements)) {
      throw new MissionFilesError('unsupported_media_type', '文件不是有效的 Excalidraw 图纸', { path });
    }
    return doc;
  }

  async prepareDownload(options: {
    resolvedRoot: ResolvedScopeRoot;
    relPath: string;
  }): Promise<MissionFileDownloadResult> {
    const normRel = normalizeRelativeSubpath(options.relPath);
    if (!normRel) {
      throw new MissionFilesError('is_a_directory', '不能直接下载根目录', { path: '' });
    }
    const { machine, rootPath, ensureExists } = options.resolvedRoot;
    if (machine === 'local') {
      const { realTarget } = this.resolveLocalSafeTarget(rootPath, normRel, ensureExists);
      return this.prepareLocalDownloadTarget(realTarget, normRel);
    }
    return this.readDownloadBytesRemote({ machine, rootPath, relPath: normRel });
  }

  async prepareExternalDownload(options: {
    machine: string;
    externalPath: string;
  }): Promise<MissionFileDownloadResult> {
    const normExt = normalizeExternalFilePath(options.externalPath);
    if (options.machine === 'local') {
      const { expanded, realTarget } = this.resolveLocalExternalTarget(normExt);
      return this.prepareLocalDownloadTarget(realTarget, normExt, basename(expanded));
    }
    return this.readExternalDownloadBytesRemote(options.machine, normExt);
  }

  async saveNodeAttachment(machine: string, name: string, bytes: Uint8Array) {
    if (!name || name === '.' || name === '..' || /[/\\\p{Cc}]/u.test(name)) {
      throw new MissionFilesError('invalid_path', 'Invalid attachment filename');
    }
    if (bytes.length > MAX_ATTACHMENT_BYTES) {
      throw new MissionFilesError('payload_too_large', 'File exceeds 16 MiB limit');
    }

    // Keep the extension and make the resulting path a single terminal argument.
    const safeName = name
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_')
      .replace(/\.+$/, '_');
    const fileName = `file-${Array.from(safeName).slice(-55).join('')}`;
    const stagingName = `.upload-${randomBytes(12).toString('hex')}`;
    if (machine === 'local') {
      const dir = await mkdtemp(join(resolve(tmpdir()), 'muho-attach-'));
      const staging = join(dir, stagingName);
      const path = join(dir, fileName);
      try {
        await writeFile(staging, bytes, { flag: 'wx', mode: 0o600 });
        await chmod(staging, 0o600);
        await rename(staging, path);
        return { path, machine, bytes: bytes.length };
      } catch (err) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
        throw this.mapFsError(err, path);
      }
    }

    const created = await this.runRemoteExec(
      machine,
      'umask 077; mktemp -d /tmp/muho-attach-XXXXXXXXXX',
      [],
    );
    const dir = created.trim();
    if (!/^\/tmp\/muho-attach-[a-zA-Z0-9]{10}$/.test(dir)) {
      throw new MissionFilesError('io', 'Invalid remote attachment directory');
    }
    const staging = `${dir}/${stagingName}`;
    const path = `${dir}/${fileName}`;
    try {
      await this.hc.fileWrite({ on: machine, path: staging, data: bytes });
      await this.runRemoteExec(
        machine,
        'test "$(wc -c < "$1")" -eq "$3" && chmod 600 "$1" && mv "$1" "$2"',
        [staging, path, String(bytes.length)],
      );
      return { path, machine, bytes: bytes.length };
    } catch (err) {
      await this.runRemoteExec(machine, 'rm -f "$1"; rmdir "$2"', [staging, dir]).catch(() => {});
      throw err;
    }
  }

  /**
   * Saves a client-pasted clipboard image onto the target Execution Machine's temp directory
   * (`$TMPDIR/muho-paste/` locally, `/tmp/muho-paste/` remotely via `hc file.write`) so any
   * coding harness (AGY, Claude Code, Codex, etc.) can attach it across machines.
   */
  async savePastedImage(options: {
    machine: string;
    bytes: Uint8Array;
  }): Promise<PastedImageSaveResult> {
    const { machine, bytes } = options;
    if (bytes.length === 0) {
      throw new MissionFilesError('invalid_path', '粘贴的图片内容为空');
    }
    if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '粘贴的图片超过 16 MiB 限制');
    }
    const mime = detectImageMimeBytes(bytes);
    if (!mime) {
      throw new MissionFilesError(
        'unsupported_media_type',
        '仅支持粘贴 PNG / JPEG / GIF / WEBP 图片',
      );
    }
    const ext =
      mime === 'image/png'
        ? 'png'
        : mime === 'image/jpeg'
          ? 'jpg'
          : mime === 'image/gif'
            ? 'gif'
            : 'webp';
    const fileName = `muho-paste-${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`;

    if (machine === 'local') {
      const uidSuffix = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
      const pasteDir = join(tmpdir(), `muho-paste-${uidSuffix}`);
      mkdirSync(pasteDir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(pasteDir, 0o700);
      } catch {
        // Ignore on filesystems that do not support POSIX chmod
      }
      const realPasteDir = realpathSync(pasteDir);
      const finalPath = join(realPasteDir, fileName);
      const tmpPath = join(realPasteDir, `.tmp.${fileName}.${randomBytes(4).toString('hex')}`);
      try {
        writeFileSync(tmpPath, bytes, { mode: 0o600 });
        chmodSync(tmpPath, 0o600);
        renameSync(tmpPath, finalPath);
      } catch (err) {
        try {
          rmSync(tmpPath, { force: true });
        } catch {
          // best-effort cleanup
        }
        throw this.mapFsError(err, finalPath);
      }
      return {
        path: finalPath,
        machine: 'local',
        mime,
        bytes: bytes.length,
      };
    }

    try {
      const mkdirRes = await this.hc.machineExec({
        on: machine,
        argv: [
          'sh',
          '-c',
          'umask 077 && DIR=$(mktemp -d /tmp/muho-paste-XXXXXXXXXX) && chmod 700 "$DIR" && printf "%s" "$DIR"',
        ],
        timeout: 10,
      });
      if (mkdirRes.timed_out) {
        throw new MissionFilesError('timeout', `远端设备 "${machine}" 创建临时目录超时`);
      }
      if (mkdirRes.code !== 0) {
        const stderr = mkdirRes.stderr
          ? Buffer.from(mkdirRes.stderr, 'base64').toString('utf8').trim()
          : '';
        throw new MissionFilesError(
          'io',
          stderr || `无法在远端设备 "${machine}" 创建临时目录`,
        );
      }
      const resolvedDir = mkdirRes.stdout
        ? Buffer.from(mkdirRes.stdout, 'base64').toString('utf8').trim()
        : '';
      const remoteDir = resolvedDir.startsWith('/tmp/muho-paste-')
        ? resolvedDir
        : '/tmp/muho-paste';
      const remotePath = `${remoteDir}/${fileName}`;
      await this.hc.fileWrite({
        on: machine,
        path: remotePath,
        data: bytes,
        encoding: 'base64',
      });
      return {
        path: remotePath,
        machine,
        mime,
        bytes: bytes.length,
      };
    } catch (err) {
      if (err instanceof MissionFilesError) throw err;
      if (
        err instanceof HcRpcError &&
        (err.kind === 'unavailable' || err.kind === 'machine_unknown')
      ) {
        throw new MissionFilesError('machine_offline', err.message);
      }
      throw new MissionFilesError(
        'io',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private resolveLocalExternalTarget(externalPath: string): { expanded: string; realTarget: string } {
    const expanded =
      externalPath === '~'
        ? homedir()
        : externalPath.startsWith('~/')
          ? join(homedir(), externalPath.slice(2))
          : externalPath;
    if (!isAbsolute(expanded)) {
      throw new MissionFilesError('invalid_path', `外部路径必须是绝对路径：${externalPath}`, {
        path: externalPath,
      });
    }
    let lst;
    try {
      lst = lstatSync(expanded);
    } catch (err) {
      throw this.mapFsError(err, externalPath);
    }
    if (lst.isSymbolicLink() && !existsSync(expanded)) {
      throw new MissionFilesError('broken_symlink', `软链已失效：${externalPath}`, {
        path: externalPath,
      });
    }
    let realTarget: string;
    try {
      realTarget = realpathSync(expanded);
    } catch (err) {
      throw this.mapFsError(err, externalPath);
    }
    this.checkCredentialPath(realTarget);
    return { expanded, realTarget };
  }

  private readExternalLocalCached(options: {
    scope: MissionFileScope;
    externalPath: string;
    ifNoneMatch?: string;
  }): MissionFileCachedReadResult {
    const { expanded, realTarget } = this.resolveLocalExternalTarget(options.externalPath);
    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, options.externalPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标外部路径是目录，暂不支持浏览外部目录：${options.externalPath}`, {
        path: options.externalPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError(
        'unsupported_media_type',
        `目标路径不是普通文件（如管道/套接字/设备），不支持预览：${options.externalPath}`,
        { path: options.externalPath },
      );
    }

    const name = basename(expanded) || basename(realTarget);
    const size = st.size;
    const mtimeMs = Math.round(st.mtimeMs);
    const etag = buildFileMetaEtag({ ino: st.ino, size, mtimeMs });

    if (etag && etagMatches(options.ifNoneMatch, etag)) {
      try {
        accessSync(realTarget, fsConstants.R_OK);
      } catch (err) {
        throw this.mapFsError(err, options.externalPath);
      }
      return { notModified: true, etag };
    }

    if (size > MAX_PREVIEW_TEXT_BYTES) {
      let head: Uint8Array;
      try {
        head = readBoundedBytesLocal(realTarget, 16);
      } catch (err) {
        throw this.mapFsError(err, options.externalPath);
      }
      const imageMime = detectImageMimeBytes(head);
      if (imageMime) {
        return {
          notModified: false,
          etag,
          data: {
            scope: options.scope,
            machine: 'local',
            path: realTarget,
            absPath: realTarget,
            isExternal: true,
            name,
            size,
            mtimeMs,
            maxPreviewBytes: MAX_PREVIEW_IMAGE_BYTES,
            status: size <= MAX_PREVIEW_IMAGE_BYTES ? 'image' : 'too_large',
          },
        };
      }
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: realTarget,
          absPath: realTarget,
          isExternal: true,
          name,
          size,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          status: 'too_large',
        },
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = readBoundedBytesLocal(realTarget, MAX_PREVIEW_TEXT_BYTES + 1);
    } catch (err) {
      throw this.mapFsError(err, options.externalPath);
    }
    if (detectImageMimeBytes(bytes)) {
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: realTarget,
          absPath: realTarget,
          isExternal: true,
          name,
          size: bytes.length,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_IMAGE_BYTES,
          status: bytes.length <= MAX_PREVIEW_IMAGE_BYTES ? 'image' : 'too_large',
        },
      };
    }
    if (bytes.length > MAX_PREVIEW_TEXT_BYTES) {
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: realTarget,
          absPath: realTarget,
          isExternal: true,
          name,
          size: bytes.length,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          status: 'too_large',
        },
      };
    }
    if (looksLikeBinaryBytes(bytes)) {
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: realTarget,
          absPath: realTarget,
          isExternal: true,
          name,
          size: bytes.length,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          status: 'binary',
        },
      };
    }

    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      notModified: false,
      etag,
      data: {
        scope: options.scope,
        machine: 'local',
        path: realTarget,
        absPath: realTarget,
        isExternal: true,
        name,
        size: bytes.length,
        mtimeMs,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'ok',
        isMarkdown: isMarkdownFilename(name),
        language: inferLanguageFromFilename(name),
        lineCount: countLines(content),
        content,
      },
    };
  }

  private readExternalRawImageLocal(externalPath: string): MissionFileRawImageResult {
    const { realTarget } = this.resolveLocalExternalTarget(externalPath);
    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, externalPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标路径是目录：${externalPath}`, {
        path: externalPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError('unsupported_media_type', `目标路径不是普通文件：${externalPath}`, {
        path: externalPath,
      });
    }
    if (st.size > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '图片超过 16 MiB 限制', {
        path: externalPath,
      });
    }
    let bytes: Uint8Array;
    try {
      bytes = readBoundedBytesLocal(realTarget, MAX_PREVIEW_IMAGE_BYTES + 1);
    } catch (err) {
      throw this.mapFsError(err, externalPath);
    }
    if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '图片超过 16 MiB 限制', {
        path: externalPath,
      });
    }
    const mime = detectImageMimeBytes(bytes);
    if (!mime) {
      throw new MissionFilesError('unsupported_media_type', '文件不是受支持的图片格式', {
        path: externalPath,
      });
    }
    return { bytes, mime, size: bytes.length, absPath: realTarget };
  }

  private async readExternalRemote(options: {
    scope: MissionFileScope;
    machine: string;
    externalPath: string;
  }): Promise<MissionFileReadResponse> {
    const script = wrapRemoteScript(REMOTE_READ_EXTERNAL_PYTHON, REMOTE_READ_EXTERNAL_SH_FALLBACK);
    const stdout = await this.runRemoteExec(options.machine, script, [
      options.externalPath,
      String(MAX_PREVIEW_TEXT_BYTES),
      String(MAX_PREVIEW_IMAGE_BYTES),
      'read',
    ]);
    const name = options.externalPath.split('/').pop() ?? options.externalPath;

    if (stdout.startsWith('---SH-FALLBACK---')) {
      const res = this.parseShFallbackRead(
        stdout,
        {
          scope: options.scope,
          machine: options.machine,
          rootPath: '',
          relPath: options.externalPath,
        },
        name,
      );
      return { ...res, path: res.absPath, isExternal: true };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端外部文件响应：${stdout.slice(0, 160)}`);
    }

    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法读取远端外部文件';
      throw new MissionFilesError(kind, message, { path: options.externalPath });
    }

    const absPath =
      typeof parsed.absPath === 'string' && parsed.absPath ? parsed.absPath : options.externalPath;
    const size = typeof parsed.size === 'number' ? parsed.size : 0;
    const mtimeMs = typeof parsed.mtimeMs === 'number' ? parsed.mtimeMs : 0;
    const maxPreviewBytes =
      typeof parsed.maxPreviewBytes === 'number'
        ? parsed.maxPreviewBytes
        : MAX_PREVIEW_TEXT_BYTES;
    const rawStatus = typeof parsed.status === 'string' ? parsed.status : '';

    if (rawStatus === 'image' || rawStatus === 'too_large') {
      return {
        scope: options.scope,
        machine: options.machine,
        path: absPath,
        absPath,
        isExternal: true,
        name,
        size,
        mtimeMs,
        maxPreviewBytes,
        status: rawStatus,
      };
    }

    const b64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64 : '';
    const bytes = Buffer.from(b64, 'base64');
    if (looksLikeBinaryBytes(bytes)) {
      return {
        scope: options.scope,
        machine: options.machine,
        path: absPath,
        absPath,
        isExternal: true,
        name,
        size: bytes.length,
        mtimeMs,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'binary',
      };
    }

    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      scope: options.scope,
      machine: options.machine,
      path: absPath,
      absPath,
      isExternal: true,
      name,
      size: bytes.length,
      mtimeMs,
      maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
      status: 'ok',
      isMarkdown: isMarkdownFilename(name),
      language: inferLanguageFromFilename(name),
      lineCount: countLines(content),
      content,
    };
  }

  private async readExternalRawImageRemote(
    machine: string,
    externalPath: string,
  ): Promise<MissionFileRawImageResult> {
    const script = wrapRemoteScript(REMOTE_READ_EXTERNAL_PYTHON, REMOTE_READ_EXTERNAL_SH_FALLBACK);
    const stdout = await this.runRemoteExec(machine, script, [
      externalPath,
      String(MAX_PREVIEW_TEXT_BYTES),
      String(MAX_PREVIEW_IMAGE_BYTES),
      'image',
    ]);

    if (stdout.startsWith('---SH-FALLBACK---')) {
      const lines = stdout.split(/\r?\n/).slice(1);
      const errIdx = lines.indexOf('---ERR---');
      if (errIdx !== -1) {
        const kind = asErrorKind(lines[errIdx + 1]);
        const msg = (lines[errIdx + 2] ?? '').trim() || '无法读取远端外部图片';
        throw new MissionFilesError(kind, msg, { path: externalPath });
      }
      const header = (lines[0] ?? '').split('\t');
      const absPath = header[1] || externalPath;
      const b64Idx = lines.indexOf('---B64---');
      const b64 = b64Idx !== -1 ? lines.slice(b64Idx + 1).join('').trim() : '';
      const bytes = Buffer.from(b64, 'base64');
      if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
        throw new MissionFilesError('payload_too_large', '远端图片超过 16 MiB 限制', {
          path: externalPath,
        });
      }
      const mime = detectImageMimeBytes(bytes);
      if (!mime) {
        throw new MissionFilesError('unsupported_media_type', '远端文件不是受支持的图片格式', {
          path: externalPath,
        });
      }
      return { bytes, mime, size: bytes.length, absPath };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端外部图片响应：${stdout.slice(0, 160)}`);
    }
    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法读取远端外部图片';
      throw new MissionFilesError(kind, message, { path: externalPath });
    }
    const b64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64 : '';
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '远端图片超过 16 MiB 限制', {
        path: externalPath,
      });
    }
    const mime = detectImageMimeBytes(bytes);
    if (!mime) {
      throw new MissionFilesError('unsupported_media_type', '远端文件不是受支持的图片格式', {
        path: externalPath,
      });
    }
    const absPath =
      typeof parsed.absPath === 'string' && parsed.absPath ? parsed.absPath : externalPath;
    return { bytes, mime, size: bytes.length, absPath };
  }

  private resolveLocalSafeTarget(
    rootPath: string,
    normRel: string,
    ensureExists?: boolean,
  ): { realRoot: string; targetRaw: string; realTarget: string } {
    if (ensureExists && !existsSync(rootPath)) {
      mkdirSync(rootPath, { recursive: true });
    }
    if (!existsSync(rootPath)) {
      throw new MissionFilesError('not_found', `根目录不存在：${rootPath}`, { path: rootPath });
    }
    let rootStat;
    try {
      rootStat = statSync(rootPath);
    } catch (err) {
      throw this.mapFsError(err, rootPath);
    }
    if (!rootStat.isDirectory()) {
      throw new MissionFilesError('not_a_directory', `根路径不是目录：${rootPath}`, {
        path: rootPath,
      });
    }

    const realRoot = realpathSync(rootPath);
    const targetRaw = normRel ? resolve(realRoot, normRel) : realRoot;
    if (!isWithinRealRoot(realRoot, targetRaw)) {
      throw new MissionFilesError('invalid_path', `路径 "${normRel}" 超出根目录范围`, {
        path: normRel,
      });
    }

    let lst;
    try {
      lst = lstatSync(targetRaw);
    } catch (err) {
      throw this.mapFsError(err, normRel || '.');
    }

    if (lst.isSymbolicLink() && !existsSync(targetRaw)) {
      throw new MissionFilesError('broken_symlink', `软链已失效：${normRel}`, { path: normRel });
    }

    let realTarget: string;
    try {
      realTarget = realpathSync(targetRaw);
    } catch (err) {
      throw this.mapFsError(err, normRel || '.');
    }

    if (!isWithinRealRoot(realRoot, realTarget)) {
      throw new MissionFilesError(
        'symlink_outside_root',
        `软链指向当前根目录之外，已拒绝访问：${normRel}`,
        { path: normRel },
      );
    }

    this.checkCredentialPath(realTarget);
    return { realRoot, targetRaw, realTarget };
  }

  private listLocal(options: {
    scope: MissionFileScope;
    rootPath: string;
    relPath: string;
    showHidden: boolean;
    ensureExists?: boolean;
  }): MissionFileListResponse {
    const { realRoot, realTarget } = this.resolveLocalSafeTarget(
      options.rootPath,
      options.relPath,
      options.ensureExists,
    );

    let dirStat;
    try {
      dirStat = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, options.relPath || '.');
    }
    if (!dirStat.isDirectory()) {
      throw new MissionFilesError('not_a_directory', `目标路径不是目录：${options.relPath || '.'}`, {
        path: options.relPath,
      });
    }

    let dirents;
    try {
      dirents = readdirSync(realTarget, { withFileTypes: true });
    } catch (err) {
      throw this.mapFsError(err, options.relPath || '.');
    }

    const entries: MissionFileEntry[] = [];
    for (const dirent of dirents) {
      const name = dirent.name;
      if (!options.showHidden && name.startsWith('.')) continue;
      if (name.startsWith('.tmp.')) continue;

      const entryRel = options.relPath ? `${options.relPath}/${name}` : name;
      const fullPath = join(realTarget, name);

      let lst;
      try {
        lst = lstatSync(fullPath);
      } catch {
        continue;
      }

      if (lst.isSymbolicLink()) {
        if (!existsSync(fullPath)) {
          entries.push({
            name,
            path: entryRel,
            type: 'symlink',
            symlinkTargetKind: 'broken',
            size: 0,
            mtimeMs: Math.round(lst.mtimeMs),
            readable: false,
          });
          continue;
        }
        try {
          const entryReal = realpathSync(fullPath);
          if (!isWithinRealRoot(realRoot, entryReal)) {
            entries.push({
              name,
              path: entryRel,
              type: 'symlink',
              symlinkTargetKind: 'outside_root',
              size: 0,
              mtimeMs: Math.round(lst.mtimeMs),
              readable: false,
            });
            continue;
          }
          const targetStat = statSync(entryReal);
          const isDir = targetStat.isDirectory();
          let readable = true;
          try {
            accessSync(entryReal, isDir ? fsConstants.R_OK | fsConstants.X_OK : fsConstants.R_OK);
          } catch {
            readable = false;
          }
          entries.push({
            name,
            path: entryRel,
            type: 'symlink',
            symlinkTargetKind: isDir ? 'dir' : 'file',
            size: isDir ? 0 : targetStat.size,
            mtimeMs: Math.round(targetStat.mtimeMs),
            readable,
          });
        } catch {
          entries.push({
            name,
            path: entryRel,
            type: 'symlink',
            symlinkTargetKind: 'broken',
            size: 0,
            mtimeMs: Math.round(lst.mtimeMs),
            readable: false,
          });
        }
        continue;
      }

      if (lst.isDirectory()) {
        let readable = true;
        try {
          accessSync(fullPath, fsConstants.R_OK | fsConstants.X_OK);
        } catch {
          readable = false;
        }
        entries.push({
          name,
          path: entryRel,
          type: 'dir',
          size: 0,
          mtimeMs: Math.round(lst.mtimeMs),
          readable,
        });
      } else {
        let readable = true;
        try {
          accessSync(fullPath, fsConstants.R_OK);
        } catch {
          readable = false;
        }
        entries.push({
          name,
          path: entryRel,
          type: 'file',
          size: lst.size,
          mtimeMs: Math.round(lst.mtimeMs),
          readable,
        });
      }
    }

    const sorted = sortEntries(entries);
    const totalCount = sorted.length;
    const truncated = totalCount > MAX_DIR_ENTRIES;
    return {
      scope: options.scope,
      machine: 'local',
      rootPath: realRoot,
      path: options.relPath,
      entries: truncated ? sorted.slice(0, MAX_DIR_ENTRIES) : sorted,
      truncated,
      totalCount,
    };
  }

  private readLocalCached(options: {
    scope: MissionFileScope;
    rootPath: string;
    relPath: string;
    ensureExists?: boolean;
    ifNoneMatch?: string;
  }): MissionFileCachedReadResult {
    const { realTarget } = this.resolveLocalSafeTarget(
      options.rootPath,
      options.relPath,
      options.ensureExists,
    );

    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, options.relPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标路径是目录而非文件：${options.relPath}`, {
        path: options.relPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError(
        'unsupported_media_type',
        `目标路径不是普通文件（如管道/套接字/设备），不支持预览：${options.relPath}`,
        { path: options.relPath },
      );
    }

    const name = options.relPath.split('/').pop() ?? basename(realTarget);
    const size = st.size;
    const mtimeMs = Math.round(st.mtimeMs);
    const etag = buildFileMetaEtag({ ino: st.ino, size, mtimeMs });

    if (etag && etagMatches(options.ifNoneMatch, etag)) {
      try {
        accessSync(realTarget, fsConstants.R_OK);
      } catch (err) {
        throw this.mapFsError(err, options.relPath);
      }
      return { notModified: true, etag };
    }

    if (size > MAX_PREVIEW_TEXT_BYTES) {
      let head: Uint8Array;
      try {
        head = readBoundedBytesLocal(realTarget, 16);
      } catch (err) {
        throw this.mapFsError(err, options.relPath);
      }
      const imageMime = detectImageMimeBytes(head);
      if (imageMime) {
        return {
          notModified: false,
          etag,
          data: {
            scope: options.scope,
            machine: 'local',
            path: options.relPath,
            absPath: realTarget,
            name,
            size,
            mtimeMs,
            maxPreviewBytes: MAX_PREVIEW_IMAGE_BYTES,
            status: size <= MAX_PREVIEW_IMAGE_BYTES ? 'image' : 'too_large',
          },
        };
      }
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: options.relPath,
          absPath: realTarget,
          name,
          size,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          status: 'too_large',
        },
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = readBoundedBytesLocal(realTarget, MAX_PREVIEW_TEXT_BYTES + 1);
    } catch (err) {
      throw this.mapFsError(err, options.relPath);
    }

    if (detectImageMimeBytes(bytes)) {
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: options.relPath,
          absPath: realTarget,
          name,
          size: bytes.length,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_IMAGE_BYTES,
          status: bytes.length <= MAX_PREVIEW_IMAGE_BYTES ? 'image' : 'too_large',
        },
      };
    }

    if (bytes.length > MAX_PREVIEW_TEXT_BYTES) {
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: options.relPath,
          absPath: realTarget,
          name,
          size: bytes.length,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          status: 'too_large',
        },
      };
    }

    if (looksLikeBinaryBytes(bytes)) {
      return {
        notModified: false,
        etag,
        data: {
          scope: options.scope,
          machine: 'local',
          path: options.relPath,
          absPath: realTarget,
          name,
          size: bytes.length,
          mtimeMs,
          maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
          status: 'binary',
        },
      };
    }

    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      notModified: false,
      etag,
      data: {
        scope: options.scope,
        machine: 'local',
        path: options.relPath,
        absPath: realTarget,
        name,
        size: bytes.length,
        mtimeMs,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'ok',
        isMarkdown: isMarkdownFilename(name),
        language: inferLanguageFromFilename(name),
        lineCount: countLines(content),
        content,
      },
    };
  }

  private readRawImageLocal(options: {
    rootPath: string;
    relPath: string;
    ensureExists?: boolean;
  }): MissionFileRawImageResult {
    const { realTarget } = this.resolveLocalSafeTarget(
      options.rootPath,
      options.relPath,
      options.ensureExists,
    );

    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, options.relPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标路径是目录：${options.relPath}`, {
        path: options.relPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError('unsupported_media_type', `目标路径不是普通文件：${options.relPath}`, {
        path: options.relPath,
      });
    }
    if (st.size > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '图片超过 16 MiB 限制', {
        path: options.relPath,
      });
    }

    let bytes: Uint8Array;
    try {
      bytes = readBoundedBytesLocal(realTarget, MAX_PREVIEW_IMAGE_BYTES + 1);
    } catch (err) {
      throw this.mapFsError(err, options.relPath);
    }
    if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '图片超过 16 MiB 限制', {
        path: options.relPath,
      });
    }
    const mime = detectImageMimeBytes(bytes);
    if (!mime) {
      throw new MissionFilesError('unsupported_media_type', '文件不是受支持的图片格式', {
        path: options.relPath,
      });
    }
    return { bytes, mime, size: bytes.length, absPath: realTarget };
  }

  private async runRemoteExec(
    machine: string,
    script: string,
    args: string[],
    timeout = 10,
  ): Promise<string> {
    let execRes;
    try {
      execRes = await this.hc.machineExec({
        on: machine,
        argv: ['sh', '-c', script, 'muho-files', ...args],
        timeout,
      });
    } catch (err) {
      if (
        err instanceof HcRpcError &&
        (err.kind === 'unavailable' || err.kind === 'machine_unknown')
      ) {
        throw new MissionFilesError('machine_offline', err.message);
      }
      throw new MissionFilesError(
        'machine_offline',
        err instanceof Error ? err.message : String(err),
      );
    }

    const stdout = execRes.stdout ? Buffer.from(execRes.stdout, 'base64').toString('utf8') : '';
    const stderr = execRes.stderr
      ? Buffer.from(execRes.stderr, 'base64').toString('utf8').trim()
      : '';

    if (execRes.timed_out) {
      throw new MissionFilesError('timeout', `远端设备 "${machine}" 读取文件超时`);
    }
    if (execRes.truncated) {
      throw new MissionFilesError('payload_too_large', '远端文件响应超过传输上限');
    }
    if (execRes.code !== 0 && !stdout.trim()) {
      throw new MissionFilesError(
        'io',
        stderr || `远端设备 "${machine}" 执行失败 (exit ${String(execRes.code)})`,
      );
    }
    return stdout;
  }

  private async listRemote(options: {
    scope: MissionFileScope;
    machine: string;
    rootPath: string;
    relPath: string;
    showHidden: boolean;
  }): Promise<MissionFileListResponse> {
    const script = wrapRemoteScript(REMOTE_LIST_PYTHON, REMOTE_LIST_SH_FALLBACK);
    const stdout = await this.runRemoteExec(options.machine, script, [
      options.rootPath,
      options.relPath,
      options.showHidden ? '1' : '0',
      String(MAX_DIR_ENTRIES),
    ]);

    if (stdout.startsWith('---SH-FALLBACK---')) {
      return this.parseShFallbackList(stdout, options);
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端目录列表输出：${stdout.slice(0, 160)}`);
    }

    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法读取远端目录';
      throw new MissionFilesError(kind, message, { path: options.relPath });
    }

    const entries = Array.isArray(parsed.entries) ? (parsed.entries as MissionFileEntry[]) : [];
    const totalCount =
      typeof parsed.totalCount === 'number' ? parsed.totalCount : entries.length;
    const truncated = Boolean(parsed.truncated);

    return {
      scope: options.scope,
      machine: options.machine,
      rootPath: typeof parsed.rootPath === 'string' ? parsed.rootPath : options.rootPath,
      path: options.relPath,
      entries,
      truncated,
      totalCount,
    };
  }

  private parseShFallbackList(
    stdout: string,
    options: { scope: MissionFileScope; machine: string; rootPath: string; relPath: string },
  ): MissionFileListResponse {
    const lines = stdout.split(/\r?\n/).slice(1);
    const errIdx = lines.indexOf('---ERR---');
    if (errIdx !== -1) {
      const kind = asErrorKind(lines[errIdx + 1]);
      const msg = (lines[errIdx + 2] ?? '').trim() || '无法读取远端目录';
      throw new MissionFilesError(kind, msg, { path: options.relPath });
    }

    let resolvedRoot = options.rootPath;
    const entries: MissionFileEntry[] = [];
    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith('ROOT\t')) {
        resolvedRoot = line.slice(5) || resolvedRoot;
        continue;
      }
      const parts = line.split('\t');
      if (parts.length < 5) continue;
      const code = parts[0];
      const symKind = parts[1];
      const size = Number.parseInt(parts[2] ?? '0', 10) || 0;
      const readable = parts[3] === '1';
      const name = parts.slice(4).join('\t');
      if (!name) continue;
      const entryRel = options.relPath ? `${options.relPath}/${name}` : name;
      if (code === 'D') {
        entries.push({
          name,
          path: entryRel,
          type: 'dir',
          size: 0,
          mtimeMs: 0,
          readable,
        });
      } else if (code === 'L') {
        const targetKind =
          symKind === 'dir' || symKind === 'file' || symKind === 'outside_root'
            ? symKind
            : 'broken';
        entries.push({
          name,
          path: entryRel,
          type: 'symlink',
          symlinkTargetKind: targetKind,
          size: targetKind === 'file' ? size : 0,
          mtimeMs: 0,
          readable,
        });
      } else {
        entries.push({
          name,
          path: entryRel,
          type: 'file',
          size,
          mtimeMs: 0,
          readable,
        });
      }
    }

    const sorted = sortEntries(entries);
    const totalCount = sorted.length;
    const truncated = totalCount > MAX_DIR_ENTRIES;
    return {
      scope: options.scope,
      machine: options.machine,
      rootPath: resolvedRoot,
      path: options.relPath,
      entries: truncated ? sorted.slice(0, MAX_DIR_ENTRIES) : sorted,
      truncated,
      totalCount,
    };
  }

  private async readRemote(options: {
    scope: MissionFileScope;
    machine: string;
    rootPath: string;
    relPath: string;
  }): Promise<MissionFileReadResponse> {
    const script = wrapRemoteScript(REMOTE_READ_PYTHON, REMOTE_READ_SH_FALLBACK);
    const stdout = await this.runRemoteExec(options.machine, script, [
      options.rootPath,
      options.relPath,
      String(MAX_PREVIEW_TEXT_BYTES),
      String(MAX_PREVIEW_IMAGE_BYTES),
      'read',
    ]);

    const name = options.relPath.split('/').pop() ?? options.relPath;

    if (stdout.startsWith('---SH-FALLBACK---')) {
      return this.parseShFallbackRead(stdout, options, name);
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端文件内容响应：${stdout.slice(0, 160)}`);
    }

    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法读取远端文件';
      throw new MissionFilesError(kind, message, { path: options.relPath });
    }

    const absPath =
      typeof parsed.absPath === 'string' && parsed.absPath
        ? parsed.absPath
        : `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`;
    const size = typeof parsed.size === 'number' ? parsed.size : 0;
    const mtimeMs = typeof parsed.mtimeMs === 'number' ? parsed.mtimeMs : 0;
    const maxPreviewBytes =
      typeof parsed.maxPreviewBytes === 'number'
        ? parsed.maxPreviewBytes
        : MAX_PREVIEW_TEXT_BYTES;
    const rawStatus = typeof parsed.status === 'string' ? parsed.status : '';

    if (rawStatus === 'image') {
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size,
        mtimeMs,
        maxPreviewBytes,
        status: 'image',
      };
    }

    if (rawStatus === 'too_large') {
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size,
        mtimeMs,
        maxPreviewBytes,
        status: 'too_large',
      };
    }

    const b64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64 : '';
    const bytes = Buffer.from(b64, 'base64');
    if (looksLikeBinaryBytes(bytes)) {
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size: bytes.length,
        mtimeMs,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'binary',
      };
    }

    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      scope: options.scope,
      machine: options.machine,
      path: options.relPath,
      absPath,
      name,
      size: bytes.length,
      mtimeMs,
      maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
      status: 'ok',
      isMarkdown: isMarkdownFilename(name),
      language: inferLanguageFromFilename(name),
      lineCount: countLines(content),
      content,
    };
  }

  private parseShFallbackRead(
    stdout: string,
    options: { scope: MissionFileScope; machine: string; rootPath: string; relPath: string },
    name: string,
  ): MissionFileReadResponse {
    const lines = stdout.split(/\r?\n/).slice(1);
    const errIdx = lines.indexOf('---ERR---');
    if (errIdx !== -1) {
      const kind = asErrorKind(lines[errIdx + 1]);
      const msg = (lines[errIdx + 2] ?? '').trim() || '无法读取远端文件';
      throw new MissionFilesError(kind, msg, { path: options.relPath });
    }
    const header = (lines[0] ?? '').split('\t');
    const tag = header[0];
    const absPath = header[1] || `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`;
    const size = Number.parseInt(header[2] ?? '0', 10) || 0;

    if (tag === 'HEAD') {
      const headB64 = header[3] ?? '';
      const headBytes = Buffer.from(headB64, 'base64');
      if (detectImageMimeBytes(headBytes)) {
        return {
          scope: options.scope,
          machine: options.machine,
          path: options.relPath,
          absPath,
          name,
          size,
          mtimeMs: 0,
          maxPreviewBytes: MAX_PREVIEW_IMAGE_BYTES,
          status: 'image',
        };
      }
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size,
        mtimeMs: 0,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'too_large',
      };
    }

    if (tag === 'LARGE') {
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size,
        mtimeMs: 0,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'too_large',
      };
    }

    const b64Idx = lines.indexOf('---B64---');
    const b64 = b64Idx !== -1 ? lines.slice(b64Idx + 1).join('').trim() : '';
    const bytes = Buffer.from(b64, 'base64');

    if (detectImageMimeBytes(bytes)) {
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size: bytes.length,
        mtimeMs: 0,
        maxPreviewBytes: MAX_PREVIEW_IMAGE_BYTES,
        status: 'image',
      };
    }

    if (looksLikeBinaryBytes(bytes)) {
      return {
        scope: options.scope,
        machine: options.machine,
        path: options.relPath,
        absPath,
        name,
        size: bytes.length,
        mtimeMs: 0,
        maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
        status: 'binary',
      };
    }

    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      scope: options.scope,
      machine: options.machine,
      path: options.relPath,
      absPath,
      name,
      size: bytes.length,
      mtimeMs: 0,
      maxPreviewBytes: MAX_PREVIEW_TEXT_BYTES,
      status: 'ok',
      isMarkdown: isMarkdownFilename(name),
      language: inferLanguageFromFilename(name),
      lineCount: countLines(content),
      content,
    };
  }

  private async readRawImageRemote(options: {
    machine: string;
    rootPath: string;
    relPath: string;
  }): Promise<MissionFileRawImageResult> {
    const script = wrapRemoteScript(REMOTE_READ_PYTHON, REMOTE_READ_SH_FALLBACK);
    const stdout = await this.runRemoteExec(options.machine, script, [
      options.rootPath,
      options.relPath,
      String(MAX_PREVIEW_TEXT_BYTES),
      String(MAX_PREVIEW_IMAGE_BYTES),
      'image',
    ]);

    if (stdout.startsWith('---SH-FALLBACK---')) {
      const lines = stdout.split(/\r?\n/).slice(1);
      const errIdx = lines.indexOf('---ERR---');
      if (errIdx !== -1) {
        const kind = asErrorKind(lines[errIdx + 1]);
        const msg = (lines[errIdx + 2] ?? '').trim() || '无法读取远端图片';
        throw new MissionFilesError(kind, msg, { path: options.relPath });
      }
      const header = (lines[0] ?? '').split('\t');
      const absPath = header[1] || `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`;
      const b64Idx = lines.indexOf('---B64---');
      const b64 = b64Idx !== -1 ? lines.slice(b64Idx + 1).join('').trim() : '';
      const bytes = Buffer.from(b64, 'base64');
      if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
        throw new MissionFilesError('payload_too_large', '远端图片超过 16 MiB 限制', {
          path: options.relPath,
        });
      }
      const mime = detectImageMimeBytes(bytes);
      if (!mime) {
        throw new MissionFilesError('unsupported_media_type', '远端文件不是受支持的图片格式', {
          path: options.relPath,
        });
      }
      return { bytes, mime, size: bytes.length, absPath };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端图片响应：${stdout.slice(0, 160)}`);
    }

    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法读取远端图片';
      throw new MissionFilesError(kind, message, { path: options.relPath });
    }

    const b64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64 : '';
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length > MAX_PREVIEW_IMAGE_BYTES) {
      throw new MissionFilesError('payload_too_large', '远端图片超过 16 MiB 限制', {
        path: options.relPath,
      });
    }
    const mime = detectImageMimeBytes(bytes);
    if (!mime) {
      throw new MissionFilesError('unsupported_media_type', '远端文件不是受支持的图片格式', {
        path: options.relPath,
      });
    }
    const absPath =
      typeof parsed.absPath === 'string' && parsed.absPath
        ? parsed.absPath
        : `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`;
    return { bytes, mime, size: bytes.length, absPath };
  }

  private async readDocument(root: ResolvedScopeRoot, relPath: string): Promise<RawDocument> {
    const { machine, rootPath, ensureExists } = root;
    if (machine !== 'local') return this.readRawDocumentRemote({ machine, rootPath, relPath });
    const { realTarget } = this.resolveLocalSafeTarget(rootPath, relPath, ensureExists);
    return this.decodeLocalDocumentFile(realTarget, relPath);
  }

  private async readExternalDocument(machine: string, path: string): Promise<RawDocument> {
    if (machine !== 'local') return this.readExternalRawDocumentRemote(machine, path);
    const { realTarget } = this.resolveLocalExternalTarget(path);
    return this.decodeLocalDocumentFile(realTarget, path);
  }

  private decodeLocalDocumentFile(realTarget: string, displayPath: string): RawDocument {
    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, displayPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标路径是目录：${displayPath}`, {
        path: displayPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError('unsupported_media_type', `目标路径不是普通文件：${displayPath}`, {
        path: displayPath,
      });
    }
    if (st.size > MAX_DOCUMENT_BYTES) {
      throw new MissionFilesError('payload_too_large', '文件超过 16 MiB 限制', {
        path: displayPath,
      });
    }
    let bytes: Uint8Array;
    try {
      bytes = readBoundedBytesLocal(realTarget, MAX_DOCUMENT_BYTES + 1);
    } catch (err) {
      throw this.mapFsError(err, displayPath);
    }
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw new MissionFilesError('payload_too_large', '文件超过 16 MiB 限制', {
        path: displayPath,
      });
    }
    if (looksLikeBinaryBytes(bytes)) {
      throw new MissionFilesError('unsupported_media_type', '文件包含二进制内容，不是有效的文本', {
        path: displayPath,
      });
    }
    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      content,
      name: basename(realTarget),
      size: bytes.length,
      absPath: realTarget,
      machine: 'local',
    };
  }

  private async readRawDocumentRemote(options: {
    machine: string;
    rootPath: string;
    relPath: string;
  }): Promise<RawDocument> {
    const script = wrapRemoteScript(REMOTE_READ_PYTHON, REMOTE_READ_SH_FALLBACK);
    const stdout = await this.runRemoteExec(options.machine, script, [
      options.rootPath,
      options.relPath,
      String(MAX_PREVIEW_TEXT_BYTES),
      String(MAX_DOCUMENT_BYTES),
      'document',
    ]);
    return this.parseRemoteDocumentOutput(
      stdout,
      options.machine,
      options.relPath,
      `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`,
    );
  }

  private async readExternalRawDocumentRemote(
    machine: string,
    externalPath: string,
  ): Promise<RawDocument> {
    const script = wrapRemoteScript(REMOTE_READ_EXTERNAL_PYTHON, REMOTE_READ_EXTERNAL_SH_FALLBACK);
    const stdout = await this.runRemoteExec(machine, script, [
      externalPath,
      String(MAX_PREVIEW_TEXT_BYTES),
      String(MAX_DOCUMENT_BYTES),
      'document',
    ]);
    return this.parseRemoteDocumentOutput(stdout, machine, externalPath, externalPath);
  }

  private parseRemoteDocumentOutput(
    stdout: string,
    machine: string,
    displayPath: string,
    fallbackAbsPath: string,
  ): RawDocument {
    if (stdout.startsWith('---SH-FALLBACK---')) {
      const lines = stdout.split(/\r?\n/).slice(1);
      const errIdx = lines.indexOf('---ERR---');
      if (errIdx !== -1) {
        const kind = asErrorKind(lines[errIdx + 1]);
        const msg = (lines[errIdx + 2] ?? '').trim() || '无法读取远端文档';
        throw new MissionFilesError(kind, msg, { path: displayPath });
      }
      const header = (lines[0] ?? '').split('\t');
      const absPath = header[1] || fallbackAbsPath;
      const b64Idx = lines.indexOf('---B64---');
      const b64 = b64Idx !== -1 ? lines.slice(b64Idx + 1).join('').trim() : '';
      const bytes = Buffer.from(b64, 'base64');
      if (bytes.length > MAX_DOCUMENT_BYTES) {
        throw new MissionFilesError('payload_too_large', '远端文档超过 16 MiB 限制', {
          path: displayPath,
        });
      }
      if (looksLikeBinaryBytes(bytes)) {
        throw new MissionFilesError('unsupported_media_type', '远端文件不是有效的文本', {
          path: displayPath,
        });
      }
      return {
        content: new TextDecoder('utf-8', { fatal: false }).decode(bytes),
        name: basename(absPath),
        size: bytes.length,
        absPath,
        machine,
      };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端文档响应：${stdout.slice(0, 160)}`);
    }
    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法读取远端文档';
      throw new MissionFilesError(kind, message, { path: displayPath });
    }
    const b64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64 : '';
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw new MissionFilesError('payload_too_large', '远端文档超过 16 MiB 限制', {
        path: displayPath,
      });
    }
    if (looksLikeBinaryBytes(bytes)) {
      throw new MissionFilesError('unsupported_media_type', '远端文件不是有效的文本', {
        path: displayPath,
      });
    }
    const absPath =
      typeof parsed.absPath === 'string' && parsed.absPath ? parsed.absPath : fallbackAbsPath;
    return {
      content: new TextDecoder('utf-8', { fatal: false }).decode(bytes),
      name: basename(absPath),
      size: bytes.length,
      absPath,
      machine,
    };
  }

  private prepareLocalDownloadTarget(
    realTarget: string,
    displayPath: string,
    preferredName?: string,
  ): MissionFileDownloadResult {
    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, displayPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标路径是目录，暂不支持直接下载：${displayPath}`, {
        path: displayPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError('unsupported_media_type', `目标路径不是普通文件：${displayPath}`, {
        path: displayPath,
      });
    }
    if (st.size > MAX_DOWNLOAD_BYTES) {
      throw new MissionFilesError('payload_too_large', '文件超过 100 MiB 下载限制', {
        path: displayPath,
      });
    }
    try {
      accessSync(realTarget, fsConstants.R_OK);
    } catch (err) {
      throw this.mapFsError(err, displayPath);
    }
    const name = (preferredName && preferredName.trim()) || basename(realTarget) || 'download';
    return {
      kind: 'local_file',
      realPath: realTarget,
      name,
      size: st.size,
      absPath: realTarget,
      machine: 'local',
    };
  }

  private async readDownloadBytesRemote(options: {
    machine: string;
    rootPath: string;
    relPath: string;
  }): Promise<MissionFileDownloadResult> {
    const script = wrapRemoteScript(REMOTE_READ_PYTHON, REMOTE_READ_SH_FALLBACK);
    const stdout = await this.runRemoteExec(
      options.machine,
      script,
      [
        options.rootPath,
        options.relPath,
        String(MAX_PREVIEW_TEXT_BYTES),
        String(MAX_REMOTE_DOWNLOAD_BYTES),
        'download',
      ],
      30,
    );
    return this.parseRemoteDownloadOutput(
      stdout,
      options.machine,
      options.relPath,
      `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`,
    );
  }

  private async readExternalDownloadBytesRemote(
    machine: string,
    externalPath: string,
  ): Promise<MissionFileDownloadResult> {
    const script = wrapRemoteScript(REMOTE_READ_EXTERNAL_PYTHON, REMOTE_READ_EXTERNAL_SH_FALLBACK);
    const stdout = await this.runRemoteExec(
      machine,
      script,
      [
        externalPath,
        String(MAX_PREVIEW_TEXT_BYTES),
        String(MAX_REMOTE_DOWNLOAD_BYTES),
        'download',
      ],
      30,
    );
    return this.parseRemoteDownloadOutput(stdout, machine, externalPath, externalPath);
  }

  private parseRemoteDownloadOutput(
    stdout: string,
    machine: string,
    displayPath: string,
    fallbackAbsPath: string,
  ): MissionFileDownloadResult {
    if (stdout.startsWith('---SH-FALLBACK---')) {
      const lines = stdout.split(/\r?\n/).slice(1);
      const errIdx = lines.indexOf('---ERR---');
      if (errIdx !== -1) {
        const kind = asErrorKind(lines[errIdx + 1]);
        const msg = (lines[errIdx + 2] ?? '').trim() || '无法下载远端文件';
        throw new MissionFilesError(kind, msg, { path: displayPath });
      }
      const header = (lines[0] ?? '').split('\t');
      const absPath = header[1] || fallbackAbsPath;
      const b64Idx = lines.indexOf('---B64---');
      const b64 = b64Idx !== -1 ? lines.slice(b64Idx + 1).join('').trim() : '';
      const bytes = Buffer.from(b64, 'base64');
      if (bytes.length > MAX_REMOTE_DOWNLOAD_BYTES) {
        throw new MissionFilesError('payload_too_large', '远端文件超过 16 MiB 下载限制', {
          path: displayPath,
        });
      }
      return {
        kind: 'bytes',
        bytes,
        name: basename(absPath) || 'download',
        size: bytes.length,
        absPath,
        machine,
      };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    } catch {
      throw new MissionFilesError('io', `无法解析远端文件下载响应：${stdout.slice(0, 160)}`);
    }
    if (!parsed || parsed.ok !== true) {
      const kind = asErrorKind(parsed?.kind);
      const message =
        typeof parsed?.message === 'string' && parsed.message.trim()
          ? parsed.message
          : '无法下载远端文件';
      throw new MissionFilesError(kind, message, { path: displayPath });
    }
    const b64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64 : '';
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length > MAX_REMOTE_DOWNLOAD_BYTES) {
      throw new MissionFilesError('payload_too_large', '远端文件超过 16 MiB 下载限制', {
        path: displayPath,
      });
    }
    const absPath =
      typeof parsed.absPath === 'string' && parsed.absPath ? parsed.absPath : fallbackAbsPath;
    return {
      kind: 'bytes',
      bytes,
      name: basename(absPath) || 'download',
      size: bytes.length,
      absPath,
      machine,
    };
  }

  private writeLocal(options: {
    scope: MissionFileScope;
    rootPath: string;
    relPath: string;
    content: string;
    bytes: Buffer;
    ensureExists?: boolean;
    expectedMtimeMs?: number;
    force: boolean;
  }): MissionFileWriteResponse {
    const { realTarget } = this.resolveLocalSafeTarget(
      options.rootPath,
      options.relPath,
      options.ensureExists,
    );

    let st;
    try {
      st = statSync(realTarget);
    } catch (err) {
      throw this.mapFsError(err, options.relPath);
    }
    if (st.isDirectory()) {
      throw new MissionFilesError('is_a_directory', `目标路径是目录：${options.relPath}`, {
        path: options.relPath,
      });
    }
    if (!st.isFile()) {
      throw new MissionFilesError('unsupported_media_type', `目标路径不是普通文件：${options.relPath}`, {
        path: options.relPath,
      });
    }
    try {
      accessSync(realTarget, fsConstants.W_OK);
    } catch (err) {
      throw this.mapFsError(err, options.relPath);
    }

    const currentMtimeMs = Math.round(st.mtimeMs);
    if (
      !options.force &&
      typeof options.expectedMtimeMs === 'number' &&
      Number.isFinite(options.expectedMtimeMs) &&
      options.expectedMtimeMs > 0 &&
      Math.abs(currentMtimeMs - Math.round(options.expectedMtimeMs)) > 2
    ) {
      throw new MissionFilesError(
        'conflict',
        '文件在磁盘上已被外部修改，请重新加载磁盘版本或确认覆盖保存',
        { path: options.relPath, meta: { mtimeMs: currentMtimeMs, size: st.size } },
      );
    }

    const mode = st.mode & 0o777;
    const parentDir = dirname(realTarget);
    const tmpPath = join(parentDir, `.tmp.muho-edit-${randomBytes(8).toString('hex')}`);
    try {
      writeFileSync(tmpPath, options.bytes, { flag: 'wx', mode });
      try {
        chmodSync(tmpPath, mode);
      } catch {
        // Ignore on filesystems without POSIX chmod
      }
      renameSync(tmpPath, realTarget);
    } catch (err) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // best-effort cleanup
      }
      throw this.mapFsError(err, options.relPath);
    }

    let afterStat;
    try {
      afterStat = statSync(realTarget);
    } catch {
      afterStat = null;
    }
    const size = afterStat ? afterStat.size : options.bytes.length;
    const mtimeMs = afterStat ? Math.round(afterStat.mtimeMs) : Date.now();
    const etag = buildFileMetaEtag({
      ino: afterStat?.ino,
      size,
      mtimeMs,
      status: 'ok',
    });

    return {
      scope: options.scope,
      machine: 'local',
      path: options.relPath,
      absPath: realTarget,
      name: basename(options.relPath),
      size,
      mtimeMs,
      lineCount: countLines(options.content),
      etag,
    };
  }

  private async writeRemote(options: {
    scope: MissionFileScope;
    machine: string;
    rootPath: string;
    relPath: string;
    content: string;
    bytes: Buffer;
    expectedMtimeMs?: number;
    force: boolean;
  }): Promise<MissionFileWriteResponse> {
    const suffix = randomBytes(8).toString('hex');
    const expectedMtimeArg =
      !options.force &&
      typeof options.expectedMtimeMs === 'number' &&
      Number.isFinite(options.expectedMtimeMs) &&
      options.expectedMtimeMs > 0
        ? String(Math.round(options.expectedMtimeMs))
        : '';
    const forceArg = options.force ? '1' : '0';

    const prepScript = wrapRemoteScript(
      REMOTE_WRITE_PREPARE_PYTHON,
      REMOTE_WRITE_PREPARE_SH_FALLBACK,
    );
    const prepOut = await this.runRemoteExec(options.machine, prepScript, [
      options.rootPath,
      options.relPath,
      expectedMtimeArg,
      forceArg,
      suffix,
    ]);

    let stagingPath: string;
    let mode = 0o644;
    let fallbackAbsPath = `${options.rootPath.replace(/\/+$/, '')}/${options.relPath}`;

    if (prepOut.startsWith('---SH-FALLBACK---')) {
      const lines = prepOut.split(/\r?\n/).slice(1);
      const errIdx = lines.indexOf('---ERR---');
      if (errIdx !== -1) {
        const kind = asErrorKind(lines[errIdx + 1]);
        const msg = (lines[errIdx + 2] ?? '').trim() || '无法写入远端文件';
        throw new MissionFilesError(kind, msg, { path: options.relPath });
      }
      const parts = (lines[0] ?? '').split('\t');
      fallbackAbsPath = parts[1] || fallbackAbsPath;
      stagingPath = parts[2] || '';
    } else {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(prepOut.trim()) as Record<string, unknown>;
      } catch {
        throw new MissionFilesError('io', `无法解析远端写入预检响应：${prepOut.slice(0, 160)}`);
      }
      if (!parsed || parsed.ok !== true) {
        const kind = asErrorKind(parsed?.kind);
        const message =
          typeof parsed?.message === 'string' && parsed.message.trim()
            ? parsed.message
            : '无法写入远端文件';
        const rawMeta = parsed?.meta as Record<string, unknown> | undefined;
        const meta =
          rawMeta && typeof rawMeta === 'object'
            ? {
                mtimeMs: typeof rawMeta.mtimeMs === 'number' ? rawMeta.mtimeMs : undefined,
                size: typeof rawMeta.size === 'number' ? rawMeta.size : undefined,
              }
            : undefined;
        throw new MissionFilesError(kind, message, { path: options.relPath, meta });
      }
      fallbackAbsPath =
        typeof parsed.realTarget === 'string' && parsed.realTarget
          ? parsed.realTarget
          : fallbackAbsPath;
      stagingPath = typeof parsed.stagingPath === 'string' ? parsed.stagingPath : '';
      if (typeof parsed.mode === 'number' && Number.isFinite(parsed.mode)) {
        mode = parsed.mode & 0o777;
      }
    }

    if (!stagingPath) {
      throw new MissionFilesError('io', '无法生成远端临时写入路径', { path: options.relPath });
    }

    try {
      await this.hc.fileWrite({
        on: options.machine,
        path: stagingPath,
        data: options.bytes,
        encoding: 'base64',
      });
    } catch (err) {
      await this.runRemoteExec(options.machine, 'rm -f -- "$1"', [stagingPath]).catch(() => {});
      if (
        err instanceof HcRpcError &&
        (err.kind === 'unavailable' || err.kind === 'machine_unknown')
      ) {
        throw new MissionFilesError('machine_offline', err.message, { path: options.relPath });
      }
      throw new MissionFilesError(
        'io',
        err instanceof Error ? err.message : String(err),
        { path: options.relPath },
      );
    }

    const commitScript = wrapRemoteScript(
      REMOTE_WRITE_COMMIT_PYTHON,
      REMOTE_WRITE_COMMIT_SH_FALLBACK,
    );
    let commitOut: string;
    try {
      commitOut = await this.runRemoteExec(options.machine, commitScript, [
        options.rootPath,
        options.relPath,
        stagingPath,
        String(options.bytes.length),
        String(mode),
        expectedMtimeArg,
        forceArg,
      ]);
    } catch (err) {
      await this.runRemoteExec(options.machine, 'rm -f -- "$1"', [stagingPath]).catch(() => {});
      throw err;
    }

    let absPath = fallbackAbsPath;
    let size = options.bytes.length;
    let mtimeMs = 0;

    if (commitOut.startsWith('---SH-FALLBACK---')) {
      const lines = commitOut.split(/\r?\n/).slice(1);
      const errIdx = lines.indexOf('---ERR---');
      if (errIdx !== -1) {
        const kind = asErrorKind(lines[errIdx + 1]);
        const msg = (lines[errIdx + 2] ?? '').trim() || '提交远端文件写入失败';
        throw new MissionFilesError(kind, msg, { path: options.relPath });
      }
      const parts = (lines[0] ?? '').split('\t');
      absPath = parts[1] || absPath;
      size = Number.parseInt(parts[2] ?? String(size), 10) || size;
      mtimeMs = Number.parseInt(parts[3] ?? '0', 10) || 0;
    } else {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(commitOut.trim()) as Record<string, unknown>;
      } catch {
        throw new MissionFilesError('io', `无法解析远端写入提交响应：${commitOut.slice(0, 160)}`);
      }
      if (!parsed || parsed.ok !== true) {
        const kind = asErrorKind(parsed?.kind);
        const message =
          typeof parsed?.message === 'string' && parsed.message.trim()
            ? parsed.message
            : '提交远端文件写入失败';
        const rawMeta = parsed?.meta as Record<string, unknown> | undefined;
        const meta =
          rawMeta && typeof rawMeta === 'object'
            ? {
                mtimeMs: typeof rawMeta.mtimeMs === 'number' ? rawMeta.mtimeMs : undefined,
                size: typeof rawMeta.size === 'number' ? rawMeta.size : undefined,
              }
            : undefined;
        throw new MissionFilesError(kind, message, { path: options.relPath, meta });
      }
      absPath =
        typeof parsed.absPath === 'string' && parsed.absPath ? parsed.absPath : absPath;
      size = typeof parsed.size === 'number' ? parsed.size : size;
      mtimeMs = typeof parsed.mtimeMs === 'number' ? parsed.mtimeMs : 0;
    }

    const etag = buildFileMetaEtag({ size, mtimeMs, status: 'ok' });
    return {
      scope: options.scope,
      machine: options.machine,
      path: options.relPath,
      absPath,
      name: basename(options.relPath),
      size,
      mtimeMs,
      lineCount: countLines(options.content),
      etag,
    };
  }

  private mapFsError(err: unknown, path: string): MissionFilesError {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      return new MissionFilesError('not_found', `路径不存在：${path}`, { path });
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return new MissionFilesError('permission_denied', `无权限访问：${path}`, { path });
    }
    if (code === 'ENOTDIR') {
      return new MissionFilesError('not_a_directory', `路径不是目录：${path}`, { path });
    }
    if (code === 'EISDIR') {
      return new MissionFilesError('is_a_directory', `路径是目录：${path}`, { path });
    }
    return new MissionFilesError(
      'io',
      err instanceof Error ? err.message : String(err),
      { path },
    );
  }
}

function asErrorKind(raw: unknown): MissionFilesErrorKind {
  switch (raw) {
    case 'invalid_path':
    case 'not_found':
    case 'not_a_directory':
    case 'is_a_directory':
    case 'permission_denied':
    case 'symlink_outside_root':
    case 'broken_symlink':
    case 'conflict':
    case 'payload_too_large':
    case 'unsupported_media_type':
    case 'machine_offline':
    case 'timeout':
    case 'io':
      return raw;
    default:
      return 'io';
  }
}
