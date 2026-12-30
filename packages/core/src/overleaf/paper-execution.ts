import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  installPaperFiles,
  localPaperDirectory,
  paperLineage,
  prepareLocalOverleafProject,
  previewLocalOverleafProject,
} from '../storage/overleaf-project.ts';
import { OverleafAdapter } from './adapter.ts';
import { PaperCompiler } from './compiler.ts';
import {
  computeAccountFingerprint,
  inspectExistingOlcliCredentials,
  OverleafCredentialStore,
} from './credentials.ts';
import { PaperError, type PaperTarget, type RemotePaperJob } from './paper-actions.ts';
import { PaperSyncService } from './paper-sync.ts';
import type { OverleafAccountIdentity, OverleafCredentialInput } from './types.ts';
import { normalizeOverleafInstanceUrl, normalizeOverleafProjectUrl } from './url.ts';

export class PaperExecution {
  private readonly compiler = new PaperCompiler();
  private readonly sync = new PaperSyncService();
  private readonly secrets: OverleafCredentialStore;
  private readonly adapter = new OverleafAdapter();

  constructor(private readonly home: string) {
    this.secrets = OverleafCredentialStore.fromFile(join(home, 'overleaf', 'credentials.json'));
  }

  // This is an explicit operator action. No credentials are read from the paper workspace.
  async verify(projectUrl: string, login: boolean, signal: AbortSignal, directory?: string) {
    const { instanceUrl, isOverleafCloud } = normalizeOverleafProjectUrl(projectUrl);
    const scope = { machine: 'local', instanceUrl, accountKey: 'default' };
    const record = await this.secrets.get(scope);
    const discovered = !record
      ? inspectExistingOlcliCredentials({ allowDefaultHostPaths: true })
      : null;
    const configuredOrigin = normalizeOverleafInstanceUrl(
      discovered?.instanceUrlHint || 'https://www.overleaf.com',
    ).instanceUrl;
    if (
      (isOverleafCloud && instanceUrl !== 'https://www.overleaf.com') ||
      (!record && instanceUrl !== configuredOrigin && instanceUrl !== 'https://www.overleaf.com')
    ) {
      throw new PaperError(
        'invalid_url',
        'Use the Overleaf instance configured on the execution machine.',
        400,
      );
    }
    let credential: OverleafCredentialInput | null;
    if (login) {
      const response = await this.adapter.startBrowserLogin({
        instanceUrl,
        signal,
        expectedAccount: record ?? undefined,
      });
      if (!response.ok || !response.ephemeralCredential) {
        throw new PaperError(
          response.error?.code ?? 'login_cancelled',
          response.error?.message ?? 'Login cancelled',
        );
      }
      credential = response.ephemeralCredential;
    } else {
      credential = record && {
        cookie: record.cookie,
        cookieName: record.cookieName,
        source: 'muho_store',
      };
      credential ??= configuredOrigin === instanceUrl ? (discovered?.credential ?? null) : null;
    }
    if (!credential)
      throw new PaperError('not_signed_in', 'Sign in to Overleaf on this machine first.');
    let access = await this.adapter.verifyProjectAccess({
      projectUrlOrId: projectUrl,
      instanceUrl,
      credential,
      signal,
      expectedAccount: record ?? undefined,
    });
    if (access.error?.code === 'session_expired' && !login && record) {
      const latest = inspectExistingOlcliCredentials({ allowDefaultHostPaths: true });
      if (
        latest.credential &&
        latest.credential.cookie !== credential.cookie &&
        normalizeOverleafInstanceUrl(latest.instanceUrlHint || 'https://www.overleaf.com')
          .instanceUrl === instanceUrl
      ) {
        credential = latest.credential;
        access = await this.adapter.verifyProjectAccess({
          projectUrlOrId: projectUrl,
          instanceUrl,
          credential,
          signal,
          expectedAccount: record,
        });
      }
    }
    if (
      !access.ok ||
      !access.canEdit ||
      !access.account ||
      !(access.account.accountUserId || access.account.accountEmail)
    ) {
      throw new PaperError(
        access.error?.code ?? 'permission_denied',
        access.error?.message ?? 'Unable to confirm account and edit access.',
      );
    }
    signal.throwIfAborted();
    await this.secrets.set(scope, {
      cookie: credential.cookie,
      cookieName: credential.cookieName,
      accountUserId: access.account.accountUserId,
      accountEmail: access.account.accountEmail,
    });
    const result = { name: access.projectName ?? access.projectId };
    if (!directory) return result;
    const preview = await previewLocalOverleafProject(
      this.home,
      { machine: 'local', directory, projectUrl },
      signal,
    );
    return { ...result, different: preview.different, missing: preview.missing.length };
  }

  private async authorize(instanceUrl: string, cacheDir: string) {
    const record = await this.secrets.get({ machine: 'local', instanceUrl, accountKey: 'default' });
    if (!record || record.instanceUrl !== instanceUrl || record.machine !== 'local') {
      throw new PaperError('not_signed_in', 'Sign in to Overleaf on this machine first.');
    }
    const expectedAccount: OverleafAccountIdentity = {
      accountEmail: record.accountEmail,
      accountUserId: record.accountUserId,
    };
    const account = join(cacheDir, 'account');
    if (
      !lstatSync(account).isFile() ||
      readFileSync(account, 'utf8') !==
        computeAccountFingerprint(instanceUrl, expectedAccount, record.cookie)
    ) {
      throw new PaperError('account_mismatch', 'Verify the bound account before continuing.');
    }
    const credential: OverleafCredentialInput = {
      cookie: record.cookie,
      cookieName: record.cookieName,
      source: 'muho_store',
    };
    return { credential, expectedAccount };
  }

  private async install({ id, binding }: PaperTarget, signal: AbortSignal) {
    const { directory } = binding;
    if (localPaperDirectory(directory, this.home) !== directory)
      throw new Error('Invalid paper directory');
    const project = await prepareLocalOverleafProject(
      this.home,
      { ...binding, machine: 'local' },
      signal,
    );
    const { files, rootDoc } = await project.pull();
    signal.throwIfAborted();
    const different = installPaperFiles(this.home, id, binding, files, project.accountFingerprint);
    return { different, rootDoc, projectName: project.projectName };
  }

  async run(job: RemotePaperJob, signal: AbortSignal) {
    signal.throwIfAborted();
    if (job.type === 'verify') return this.verify(job.projectUrl, false, signal, job.directory);
    if (job.type === 'directory') return localPaperDirectory(job.directory, this.home);
    const { id, binding } = job.target;
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !/^[a-zA-Z0-9_-]+$/.test(binding.generation)) {
      throw new PaperError('invalid_params', 'Invalid paper identity.', 400);
    }
    if (job.type === 'install') return this.install(job.target, signal);
    const { instanceUrl, projectId } = normalizeOverleafProjectUrl(binding.projectUrl);
    const { cacheDir, generation } = paperLineage(this.home, id, binding);
    if (
      realpathSync(cacheDir) !== cacheDir ||
      !lstatSync(join(cacheDir, 'installed')).isFile() ||
      localPaperDirectory(binding.directory, this.home) !== binding.directory
    ) {
      throw new PaperError('binding_changed', 'Verify the paper directory again.');
    }
    const ctx = {
      instanceUrl,
      projectId,
      signal,
      generation,
      directory: binding.directory,
      cacheDir,
      assertCurrent: () => paperLineage(this.home, id, binding),
    };
    const online = async () => ({ ...ctx, ...(await this.authorize(instanceUrl, cacheDir)) });
    const action = job.action;
    switch (action.op) {
      case 'checkpoint': {
        const event = await this.sync.checkpoint(ctx, action.source);
        return event ? { id: event.id, changed: event.files.length } : null;
      }
      case 'history':
        return this.sync.history(ctx);
      case 'restore':
        return this.sync.restore(ctx, action.id);
      case 'preview':
        return this.sync.preview(await online());
      case 'publish':
        return this.sync.publish(await online(), action);
      case 'compile':
        return this.compiler.compile(ctx, action.source, action.rootDoc, async (resourcePath) => {
          const session = await online();
          const access = await this.adapter.verifyProjectAccess({
            ...session,
            projectUrlOrId: projectId,
            requireEditPermission: false,
          });
          if (!access.ok)
            throw new PaperError(
              access.error?.code ?? 'permission_denied',
              'Verify the bound account.',
            );
          return this.adapter.downloadCompiledPdf({ ...session, resourcePath });
        });
      case 'last':
        return this.compiler.last(ctx);
      case 'pdf':
        return this.compiler.pdf(ctx, action.revision);
      case 'synctex':
        return this.compiler.synctex(ctx, action);
    }
  }

  async dispose() {
    this.compiler.dispose();
    await this.adapter.dispose();
  }
}
