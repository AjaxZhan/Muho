import { randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { type OverleafBinding, type OverleafConfig, OverleafConfigSchema } from '@muho/shared';
import AdmZip from 'adm-zip';
import {
  inspectExistingOlcliCredentials,
  normalizeOverleafInstanceUrl,
  normalizeOverleafProjectUrl,
  OverleafAdapter,
  OverleafCredentialStore,
} from '../overleaf/index.ts';
import { sha256Hex, writeAtomicFile } from './mission-store.ts';

const adapter = new OverleafAdapter();
const maxProjectBytes = 128 * 1024 * 1024;

export function pathsOverlap(left: string, right: string): boolean {
  const key = (path: string) => join(resolve(path), sep).normalize().toLowerCase();
  return key(left).startsWith(key(right)) || key(right).startsWith(key(left));
}

// Check every existing component, including dangling links. Missing components
// are only created after the project, directory and node have all been checked.
function checkDirectory(path: string, create = false) {
  const { root } = parse(path);
  let current = root;
  for (const part of path.slice(root.length).split(sep)) {
    const next = join(current, part);
    const stat = lstatSync(next, { throwIfNoEntry: false });
    if (!stat) {
      if (!create) break;
      mkdirSync(next, { mode: 0o700 });
    } else if (!stat.isDirectory()) {
      throw new Error('Overleaf requires a directory without symlinks.');
    }
    current = next;
  }
  accessSync(current, constants.R_OK | constants.W_OK | constants.X_OK);
}

export function localPaperDirectory(input: string, muhoHome: string) {
  const expanded = input.startsWith('~/') ? join(homedir(), input.slice(2)) : input;
  if (!isAbsolute(expanded) || input.split(/[\\/]/).includes('..') || /\p{Cc}/u.test(input)) {
    throw new Error('Choose an absolute Overleaf directory.');
  }
  // macOS exposes the system temporary directory through /var and /tmp.
  const directory =
    process.platform === 'darwin' && /^\/(tmp|var)\//.test(expanded)
      ? resolve(`/private${expanded}`)
      : resolve(expanded);
  if (
    directory === parse(directory).root ||
    pathsOverlap(directory, realpathSync(muhoHome)) ||
    directory === homedir() ||
    directory.split(sep).some((part) => /^\.(?:ssh|muho|git)$/i.test(part))
  ) {
    throw new Error('Choose a dedicated paper directory outside Muho storage.');
  }
  checkDirectory(directory);
  return directory;
}

export function unpackOverleafZip(zip: Buffer): Map<string, Buffer> {
  if (zip.length > maxProjectBytes) throw new Error('Overleaf archive too large.');
  const archive = new AdmZip(zip, { maxSize: maxProjectBytes });
  if (archive.getEntryCount() > 5000) throw new Error('Too many Overleaf entries.');
  const files = new Map<string, Buffer>();
  const names = new Set<string>();
  for (const entry of archive.getEntries()) {
    const name = entry.entryName.replace(/\/$/, '');
    const key = name.normalize().toLowerCase();
    const parts = key.split('/');
    const kind = (entry.attr >>> 16) & 0o170000;
    if (
      parts.length > 64 ||
      parts.some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[. ]$/.test(part) ||
          /^(?:\.git|\.muho|\.ssh|\.olauth|\.env(?:\..*)?)$/.test(part),
      ) ||
      /[\\:\p{Cc}\ufffd]/u.test(name) ||
      names.has(key) ||
      entry.header.encrypted ||
      (kind && kind !== (entry.isDirectory ? 0o040000 : 0o100000))
    ) {
      throw new Error('Unsafe or ambiguous Overleaf archive entry.');
    }
    names.add(key);
    if (entry.isDirectory) continue;
    const data = entry.getData();
    if (data.length !== entry.header.size || Bun.hash.crc32(data) !== entry.header.crc) {
      throw new Error('Damaged Overleaf archive.');
    }
    files.set(name, data);
  }
  if (!files.size) throw new Error('Empty Overleaf archive.');
  return files;
}

export function localOverleafConfig(muhoHome: string, raw: unknown) {
  const input = OverleafConfigSchema.parse(raw);
  const { projectUrl, isOverleafCloud, instanceUrl } = normalizeOverleafProjectUrl(
    input.projectUrl,
  );
  if (isOverleafCloud && instanceUrl !== 'https://www.overleaf.com') {
    throw new Error('Use https://www.overleaf.com for Overleaf Cloud.');
  }
  if (input.machine !== 'local') throw new Error('Remote Overleaf binding is unavailable.');
  const directory = localPaperDirectory(input.directory, muhoHome);
  return { ...input, directory, projectUrl };
}

export async function prepareLocalOverleafProject(
  muhoHome: string,
  config: OverleafConfig,
  signal: AbortSignal,
) {
  const { instanceUrl, projectId, projectUrl } = normalizeOverleafProjectUrl(config.projectUrl);
  const store = OverleafCredentialStore.fromFile(join(muhoHome, 'overleaf', 'credentials.json'));
  const record = await store.get({ machine: 'local', instanceUrl, accountKey: 'default' });
  if (
    record &&
    (record.machine !== 'local' ||
      record.instanceUrl !== instanceUrl ||
      record.accountKey !== 'default' ||
      !record.cookie)
  )
    throw new Error('Invalid Overleaf account.');
  const prior = record ? null : inspectExistingOlcliCredentials({ allowDefaultHostPaths: true });
  const credential = record
    ? { cookie: record.cookie, cookieName: record.cookieName, source: 'muho_store' as const }
    : prior?.credential &&
        normalizeOverleafInstanceUrl(prior.instanceUrlHint || 'https://www.overleaf.com')
          .instanceUrl === instanceUrl
      ? prior.credential
      : null;
  if (!credential) throw new Error('Sign in to Overleaf on the execution machine first.');
  const request = {
    instanceUrl,
    projectId,
    signal,
    credential,
  };
  const access = await adapter.verifyProjectAccess({
    ...request,
    projectUrlOrId: projectUrl,
    requireEditPermission: true,
    expectedAccount: record
      ? { accountEmail: record.accountEmail, accountUserId: record.accountUserId }
      : undefined,
  });
  if (!access.ok || !access.canEdit || !access.account) {
    throw new Error(
      `Overleaf project verification failed: ${access.error?.code ?? 'permission_denied'}`,
    );
  }
  const accountFingerprint = access.account.accountFingerprint;
  if (!access.account.accountUserId && !access.account.accountEmail)
    throw new Error('Unable to verify Overleaf account.');
  if (!record) {
    signal.throwIfAborted();
    await store.set(
      { machine: 'local', instanceUrl },
      {
        cookie: credential.cookie,
        cookieName: credential.cookieName,
        accountEmail: access.account.accountEmail,
        accountUserId: access.account.accountUserId,
      },
    );
  }
  return {
    projectName: access.projectName ?? undefined,
    accountFingerprint,
    async pull() {
      const snapshot = await adapter.getProjectSnapshot(request);
      const files = unpackOverleafZip(await adapter.downloadProjectZip(request));
      if (
        snapshot.projectId !== projectId ||
        files.size !== snapshot.entries.length ||
        snapshot.entries.some((entry) => !files.has(entry.path))
      ) {
        throw new Error('Overleaf project changed during download. Retry the binding.');
      }
      const rootDoc = snapshot.entries.find((entry) => entry.id === snapshot.rootDocId)?.path;
      return { files, rootDoc };
    },
  };
}

function previewPaperFiles(directory: string, files: Map<string, Buffer>) {
  const different: string[] = [];
  const missing: string[] = [];
  for (const [name, content] of files) {
    const target = join(directory, name);
    checkDirectory(dirname(target));
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat) missing.push(name);
    else if (!stat.isFile() || stat.nlink !== 1) {
      throw new Error('Overleaf files must be regular files without links.');
    } else if (stat.size !== content.length || !readFileSync(target).equals(content)) {
      different.push(name);
    }
  }
  return { different, missing };
}

/** Read-only preview for the creation/edit form. Submit always verifies the project again. */
export async function previewLocalOverleafProject(
  muhoHome: string,
  raw: unknown,
  signal: AbortSignal,
) {
  const config = localOverleafConfig(muhoHome, raw);
  const project = await prepareLocalOverleafProject(muhoHome, config, signal);
  const { files, rootDoc } = await project.pull();
  return {
    projectName: project.projectName,
    rootDoc,
    ...previewPaperFiles(config.directory, files),
  };
}

function baselineHash(files: Map<string, Buffer>) {
  const entries = Array.from(files, ([name, data]) => [name.normalize(), sha256Hex(data)]);
  return sha256Hex(JSON.stringify(entries.sort(([a], [b]) => a.localeCompare(b))));
}

// Retry from the verified initial download. A collaborator may have edited the
// project between an interrupted install and restart, so never mix two ZIPs.
function readBaseline(base: string) {
  checkDirectory(base);
  const files = new Map<string, Buffer>();
  let remaining = maxProjectBytes;
  const visit = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) {
        visit(path, `${name}/`);
        continue;
      }
      const stat = lstatSync(path);
      remaining -= stat.size;
      if (!stat.isFile() || stat.nlink !== 1 || remaining < 0 || files.size >= 5000) {
        throw new Error('Invalid Overleaf baseline.');
      }
      files.set(name, readFileSync(path));
    }
  };
  visit(base, '');
  return files;
}

// Keep the content lineage separate from the short-lived authorization generation.
// A restore must compare against the original common ancestor, not today's ZIP.
function lineageKey(binding: OverleafBinding, accountFingerprint: string) {
  return sha256Hex(
    JSON.stringify([binding.projectUrl, binding.machine, binding.directory, accountFingerprint]),
  );
}

export function paperLineage(home: string, id: string, binding: OverleafBinding) {
  const parent = join(realpathSync(home), 'overleaf', 'projects', id);
  const folder = join(parent, binding.generation);
  checkDirectory(folder);
  const read = (file: string) => {
    const path = join(folder, file);
    if (!lstatSync(path).isFile()) throw new Error('Invalid paper lineage');
    return readFileSync(path, 'utf8');
  };
  const key = lineageKey(binding, read('account'));
  if (read('identity') !== key) throw new Error('Verify the paper workspace before continuing.');
  const index = join(parent, key + '.lineage');
  if (!lstatSync(index).isFile() || readFileSync(index, 'utf8') !== binding.generation)
    throw new Error('Stale paper generation.');
  const generation = read('lineage');
  if (!/^[a-zA-Z0-9_-]+$/.test(generation)) throw new Error('Invalid paper lineage');
  const cacheDir = join(parent, generation);
  checkDirectory(cacheDir);
  if (!lstatSync(join(cacheDir, 'installed')).isFile())
    throw new Error('Verify the paper installation.');
  return { cacheDir, generation };
}

export function installPaperFiles(
  muhoHome: string,
  missionId: string,
  binding: OverleafBinding,
  files: Map<string, Buffer>,
  accountFingerprint: string,
) {
  const { directory, generation } = binding;
  const project = join(realpathSync(muhoHome), 'overleaf', 'projects', missionId, generation);
  const base = join(project, 'base');
  checkDirectory(project, true);
  const identity = lineageKey(binding, accountFingerprint);
  const index = join(dirname(project), identity + '.lineage');
  const existing = lstatSync(index, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('Unsafe paper lineage pointer.');
  const previous = existing ? readFileSync(index, 'utf8') : generation;
  if (!/^[a-zA-Z0-9_-]+$/.test(previous)) throw new Error('Invalid paper lineage');
  if (previous !== generation) {
    const first = paperLineage(muhoHome, missionId, { ...binding, generation: previous });
    const { different } = previewPaperFiles(directory, files);
    writeAtomicFile(join(project, 'account'), accountFingerprint, { mode: 0o600 });
    writeAtomicFile(join(project, 'identity'), identity, { mode: 0o600 });
    writeAtomicFile(join(project, 'lineage'), first.generation, { mode: 0o600 });
    writeAtomicFile(index, generation, { mode: 0o600 });
    return different;
  }
  if (existing && lstatSync(join(project, 'lineage'), { throwIfNoEntry: false })) {
    const first = paperLineage(muhoHome, missionId, binding);
    if (first.generation !== generation) return previewPaperFiles(directory, files).different;
  }
  const manifest = join(project, 'base.sha256');
  const installed = join(project, 'installed');
  const marker = lstatSync(installed, { throwIfNoEntry: false });
  if (marker && !marker.isFile()) throw new Error('Invalid Overleaf installation state.');
  // Publish a complete, verified baseline before making the first draft visible.
  // A failed node launch can be retried without replacing it or recreating deletions.
  if (!lstatSync(base, { throwIfNoEntry: false })) {
    if (marker) throw new Error('Missing Overleaf baseline.');
    const stage = mkdtempSync(join(project, '.base-'));
    try {
      for (const [name, data] of files) {
        writeAtomicFile(join(stage, name), data, { mode: 0o600 });
      }
      writeAtomicFile(manifest, baselineHash(files), { mode: 0o600 });
      writeAtomicFile(join(project, 'account'), accountFingerprint, { mode: 0o600 });
      renameSync(stage, base);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  const account = join(project, 'account');
  if (!lstatSync(account).isFile() || readFileSync(account, 'utf8') !== accountFingerprint) {
    throw new Error('Overleaf account changed. Rebind the project.');
  }
  const baseline = readBaseline(base);
  if (!lstatSync(manifest).isFile() || baselineHash(baseline) !== readFileSync(manifest, 'utf8')) {
    throw new Error('Overleaf baseline verification failed.');
  }
  const { different, missing } = previewPaperFiles(directory, baseline);
  if (!marker) {
    const uncertain = join(project, 'unbased.json');
    if (!lstatSync(uncertain, { throwIfNoEntry: false })) {
      writeAtomicFile(uncertain, JSON.stringify(different), { mode: 0o600 });
    }
    for (const name of missing) {
      const target = join(directory, name);
      checkDirectory(dirname(target), true);
      const temp = join(dirname(target), `.muho-${randomUUID()}`);
      const data = baseline.get(name);
      if (!data) throw new Error('Missing Overleaf file.');
      writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
      try {
        // Atomic no-replace publication, even if an editor won the race.
        linkSync(temp, target);
      } finally {
        rmSync(temp, { force: true });
      }
    }
    writeAtomicFile(installed, 'ok', { mode: 0o600 });
  }
  writeAtomicFile(join(project, 'identity'), identity, { mode: 0o600 });
  writeAtomicFile(join(project, 'lineage'), generation, { mode: 0o600 });
  writeAtomicFile(index, generation, { mode: 0o600 });
  return different;
}
