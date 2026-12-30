#!/usr/bin/env node
/**
 * Isolated Node (>=22) worker for `@aloth/olcli` operations.
 *
 * Security & lifecycle boundaries:
 * - Reads one JSON request from stdin; NEVER accepts session cookies in argv or env.
 * - Writes one JSON response to stdout; never logs raw cookies.
 * - Never writes to the user's global `olcli` config file.
 * - Exits immediately after finishing or on SIGTERM/SIGINT.
 */

import { pathToFileURL } from 'node:url';

async function readAllStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function collectEntries(rootFolders) {
  const entries = [];
  const walk = (folder, prefix) => {
    for (const doc of folder.docs || []) {
      entries.push({
        id: doc._id,
        path: prefix ? `${prefix}/${doc.name}` : doc.name,
        type: 'doc',
      });
    }
    for (const file of folder.fileRefs || []) {
      entries.push({
        id: file._id,
        path: prefix ? `${prefix}/${file.name}` : file.name,
        type: 'file',
      });
    }
    for (const sub of folder.folders || []) {
      const next = prefix ? `${prefix}/${sub.name}` : sub.name;
      walk(sub, next);
    }
  };
  for (const folder of rootFolders || []) {
    walk(folder, '');
  }
  return entries;
}

function serializeError(err) {
  if (!err || typeof err !== 'object') {
    return { name: 'Error', message: String(err) };
  }
  return {
    name: typeof err.name === 'string' ? err.name : 'Error',
    message: typeof err.message === 'string' ? err.message : String(err),
    status: typeof err.status === 'number' ? err.status : undefined,
    code: typeof err.code === 'string' ? err.code : undefined,
    detail: typeof err.detail === 'string' ? err.detail : undefined,
  };
}

async function loadSdk() {
  const override = process.env.MUHO_OLCLI_MODULE_PATH?.trim();
  if (override) {
    const specifier = override.startsWith('file://') ? override : pathToFileURL(override).href;
    return import(specifier);
  }
  return import('@aloth/olcli');
}

function withBootstrapTimeout(promise, timeoutMs) {
  if (typeof timeoutMs !== 'number' || timeoutMs <= 0) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Request timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function main() {
  const raw = await readAllStdin();
  if (!raw.trim()) {
    throw new Error('Empty worker request payload');
  }
  const req = JSON.parse(raw);
  const sdk = await loadSdk();
  const { OverleafClient, merge3Way } = sdk;

  if (req.op === 'merge3Way') {
    const result = merge3Way(req.base, req.local, req.remote);
    process.stdout.write(JSON.stringify({ ok: true, result }));
    return;
  }

  const client = await withBootstrapTimeout(
    OverleafClient.fromSessionCookie(
      req.cookie,
      req.instanceUrl,
      req.cookieName || 'overleaf_session2',
    ),
    req.timeoutMs,
  );
  if (typeof req.timeoutMs === 'number' && req.timeoutMs > 0) {
    client.setGlobalTimeout(req.timeoutMs);
  }

  const account = {
    accountEmail: client.accountEmail ?? null,
    accountUserId: client.accountUserId ?? null,
  };

  if (req.op === 'verifySession') {
    const projects = await client.listProjects();
    let emptyListSuspicious = false;
    if (projects.length === 0) {
      // Guard against midway session expiry where listProjects() returned [] on a login page.
      await OverleafClient.fromSessionCookie(
        req.cookie,
        req.instanceUrl,
        req.cookieName || 'overleaf_session2',
      );
      emptyListSuspicious = true;
    }
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: {
          account,
          projectCount: projects.length,
          emptyListSuspicious,
        },
      }),
    );
    return;
  }

  if (req.op === 'getProjectSnapshot') {
    const info = await client.getProjectInfo(req.projectId);
    const entries = collectEntries(info.rootFolder || []);
    let permissionsLevel = 'unknown';
    const firstDoc = entries.find((e) => e.type === 'doc');
    if (firstDoc) {
      const doc = await client.readDoc(req.projectId, firstDoc.path, { projectInfo: info });
      if (doc.permissionsLevel) permissionsLevel = doc.permissionsLevel;
    }
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: {
          account,
          snapshot: {
            projectId: info._id || req.projectId,
            name: info.name || req.projectId,
            rootDocId: info.rootDoc_id ?? null,
            entries,
            permissionsLevel,
          },
        },
      }),
    );
    return;
  }

  if (req.op === 'downloadProjectZip') {
    const buf = await client.downloadProject(req.projectId, req.timeoutMs);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: { base64: buf.toString('base64') },
      }),
    );
    return;
  }

  if (req.op === 'readDoc') {
    const doc = await client.readDoc(req.projectId, req.filePath);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: {
          docId: doc.docId,
          path: doc.path,
          content: doc.content,
          version: doc.version,
          type: doc.type,
          permissionsLevel: doc.permissionsLevel || 'unknown',
        },
      }),
    );
    return;
  }

  if (req.op === 'planDocEdit') {
    const plan = await client.planDocEdit(
      req.projectId,
      req.filePath,
      { content: req.content },
      {
        ...(req.baseContent !== undefined ? { baseContent: req.baseContent } : {}),
        ...(req.createIfMissing ? { createIfMissing: true } : {}),
      },
    );
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: {
          docId: plan.docId,
          path: plan.path,
          willCreate: plan.willCreate,
          version: plan.version,
          type: plan.type,
          permissionsLevel: plan.permissionsLevel || 'unknown',
          changed: plan.changed,
          opCount: plan.ops.length,
          batchCount: plan.batchCount,
          before: plan.before,
          after: plan.after,
          diff: plan.diff,
          mergedRemoteChanges: Boolean(plan.mergedRemoteChanges),
        },
      }),
    );
    return;
  }

  if (req.op === 'downloadPdf') {
    const buf = await client.downloadPdf(req.projectId, req.timeoutMs, req.resourcePath);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        result: { base64: buf.toString('base64') },
      }),
    );
    return;
  }

  throw new Error(`Unsupported worker operation: ${String(req.op)}`);
}

main()
  .then(() => {
    process.stdout.write('', () => process.exit(0));
  })
  .catch((err) => {
    process.stdout.write(JSON.stringify({ ok: false, error: serializeError(err) }), () => {
      process.exit(1);
    });
  });
