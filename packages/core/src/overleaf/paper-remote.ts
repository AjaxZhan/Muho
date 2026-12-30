import type { FolderEntry, OverleafClient, ProjectInfo } from '@aloth/olcli';
import { OverleafAdapter } from './adapter.ts';
import { accountsMatch, computeAccountFingerprint } from './credentials.ts';
import { OverleafAdapterError } from './errors.ts';
import {
  MAX_FILES,
  MAX_TEXT,
  MAX_TREE,
  type PaperStore,
  type PaperVersion,
  paperPath,
  safePart,
} from './paper-store.ts';
import type { PaperSyncContext } from './paper-sync.ts';
import { EmbeddedOlcliExecutor } from './runtime.ts';

interface Entity {
  id: string;
  type: 'doc' | 'file';
}

function projectTree(info: ProjectInfo, projectId: string) {
  if (info._id !== projectId || info.rootFolder?.length !== 1)
    throw new Error('Invalid project tree');
  const entries = new Map<string, Entity>();
  const folders: Record<string, string> = Object.create(null);
  const ids = new Set<string>();
  const visit = (folder: FolderEntry, prefix: string, depth: number) => {
    if (depth > 32 || !folder._id || ids.has(folder._id)) throw new Error('Invalid project folder');
    ids.add(folder._id);
    folders[prefix] = folder._id;
    const names = new Set<string>();
    const child = (name: string) => {
      const normalized = name.normalize('NFC').toLowerCase();
      if (names.has(normalized) || /[/\\]/.test(name)) throw new Error('Ambiguous project path');
      names.add(normalized);
      return prefix ? `${prefix}/${name}` : name;
    };
    for (const type of ['doc', 'file'] as const) {
      for (const item of (type === 'doc' ? folder.docs : folder.fileRefs) ?? []) {
        const path = child(item.name);
        if (!paperPath(path)) continue;
        if (!/^[a-z0-9_-]+$/i.test(item._id) || ids.has(item._id))
          throw new Error('Invalid project entry');
        ids.add(item._id);
        entries.set(path, { id: item._id, type });
      }
    }
    for (const sub of folder.folders ?? []) {
      const path = child(sub.name);
      if (safePart(sub.name)) visit(sub, path, depth + 1);
    }
  };
  visit(info.rootFolder[0], '', 0);
  if (ids.size > MAX_FILES) throw new Error('Too many project entries');
  return { entries, folders };
}

// Keep one validated SDK session and project tree per scan. No implicit HTTP upload fallback.
export class PaperRemote extends OverleafAdapter {
  async connect(ctx: PaperSyncContext, store: PaperStore) {
    const { projectId, instanceUrl, signal, credential } = ctx;
    const call = async <T>(request: () => Promise<T>) => {
      signal?.throwIfAborted();
      this.assertNotInCooldown(instanceUrl);
      try {
        return await request();
      } catch (error) {
        throw this.classifyAndTrackRateLimit(error, instanceUrl, {
          secretToRedact: credential.cookie,
        });
      }
    };
    const executor = await this.getExecutor();
    if (!(executor instanceof EmbeddedOlcliExecutor)) {
      throw new OverleafAdapterError('runtime_incompatible', 'Paper OT requires the embedded SDK');
    }
    if (!credential?.cookie.trim())
      throw new OverleafAdapterError('not_signed_in', 'Sign in to Overleaf');
    const client = await call(() =>
      executor.createClient({
        instanceUrl,
        cookie: credential.cookie,
        cookieName: credential.cookieName,
        signal,
      }),
    );
    const account = {
      accountEmail: client.accountEmail ?? null,
      accountUserId: client.accountUserId ?? null,
    };
    const fingerprint = computeAccountFingerprint(instanceUrl, account);
    if (
      (!account.accountEmail && !account.accountUserId) ||
      (ctx.expectedAccount && !accountsMatch(ctx.expectedAccount, account)) ||
      (store.account && store.account !== fingerprint)
    ) {
      throw new OverleafAdapterError('account_mismatch', 'Verify the bound Overleaf account');
    }

    const project = async () => {
      const info = await call(() => client.getProjectInfo(projectId));
      return { info, ...projectTree(info, projectId) };
    };
    let size = 0;
    const remember = (data: Buffer) => {
      size += data.length;
      if (size > MAX_TREE) throw new Error('Remote paper too large');
      return store.put(data);
    };
    const read = async (path: string, entity: Entity, info: ProjectInfo): Promise<PaperVersion> => {
      if (entity.type === 'file') {
        const data = await call(() => client.downloadFile(projectId, entity.id, 'file'));
        if (/^\s*(?:<!doctype html|<html)/i.test(data.toString('utf8', 0, 128))) {
          throw new OverleafAdapterError(
            'interstitial_blocked',
            'Unexpected HTML response for asset',
          );
        }
        return { hash: remember(data), id: entity.id };
      }
      const doc = await call(() => client.readDoc(projectId, path, { projectInfo: info }));
      checkDocument(doc, path, entity.id);
      return { hash: remember(Buffer.from(doc.content)), id: doc.docId, version: doc.version };
    };
    const { info, entries } = await project();
    const remote = new Map<string, PaperVersion>();
    for (const [path, entity] of entries) {
      remote.set(path, await read(path, entity, info));
    }
    store.account = fingerprint;
    return {
      remote,
      async readBack(path: string) {
        size = 0;
        const tree = await project();
        const entity = tree.entries.get(path);
        return entity && read(path, entity, tree.info);
      },
      async push(path: string, content: string, expected: PaperVersion | undefined) {
        if (!Array.from(remote.values()).some((item) => item.version !== undefined)) {
          throw new OverleafAdapterError(
            'permission_denied',
            'No verified editable project document',
          );
        }
        let id = expected?.id;
        let version = expected?.version;
        if (!expected) {
          // createDoc is create-only. Never let editDoc update a newly appeared namesake.
          const tree = await project();
          if (tree.entries.has(path)) throw new Error('Remote path already exists');
          const parts = path.split('/');
          const name = parts.pop();
          if (!name) throw new Error('Missing paper filename');
          const folder = await call(() =>
            client.resolveFolderId(projectId, tree.folders, parts.join('/')),
          );
          id = await call(() => client.createDoc(projectId, folder, name));
          const empty = await call(() => client.readDoc(projectId, path));
          checkDocument(empty, path, id);
          if (empty.content !== '') throw new Error('New document already edited');
          version = empty.version;
        }
        if (!id || version === undefined) throw new Error('Missing OT precondition');
        await call(() =>
          client.editDoc(
            projectId,
            path,
            { content },
            {
              guardedDocId: id,
              expectedVersion: version,
              maxBatchBytes: MAX_TEXT,
              createIfMissing: false,
              verify: true,
            },
          ),
        );
        return id;
      },
    };
  }
}

function checkDocument(
  doc: Awaited<ReturnType<OverleafClient['readDoc']>>,
  path: string,
  id: string,
) {
  if (
    doc.path !== path ||
    doc.docId !== id ||
    !Number.isSafeInteger(doc.version) ||
    doc.version < 0
  ) {
    throw new Error('Invalid remote document version');
  }
  if (doc.permissionsLevel !== 'owner' && doc.permissionsLevel !== 'readAndWrite') {
    throw new OverleafAdapterError('permission_denied', 'Overleaf editing permission required');
  }
  if (doc.type !== 'sharejs-text-ot' && doc.type !== 'history-ot') {
    throw new OverleafAdapterError('ot_unsupported_format', 'Unsupported OT format');
  }
}
