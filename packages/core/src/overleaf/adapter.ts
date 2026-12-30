import { createHash } from 'node:crypto';
import {
  createChromiumLauncher,
  findInstalledBrowser,
  isHeadlessExecutionEnvironment,
  runIsolatedBrowserLogin,
} from './browser-login.ts';
import {
  accountsMatch,
  buildSanitizedAccount,
  DEFAULT_OVERLEAF_COOKIE_NAME,
  type OverleafCredentialStore,
} from './credentials.ts';
import { classifyOverleafError, OverleafAdapterError } from './errors.ts';
import { conservativeMerge3Way, reconcileUnknownWriteOutcome } from './reconcile.ts';
import {
  createOverleafExecutor,
  type OverleafRuntimeExecutor,
  type OverleafRuntimeOptions,
  probeOverleafRuntime,
} from './runtime.ts';
import type {
  OverleafBrowserLoginOptions,
  OverleafBrowserLoginResult,
  OverleafDocSnapshot,
  OverleafDownloadPdfRequest,
  OverleafEditPlan,
  OverleafPlanDocEditRequest,
  OverleafProjectOpRequest,
  OverleafProjectPermission,
  OverleafProjectSnapshot,
  OverleafProjectVerification,
  OverleafReadDocRequest,
  OverleafRuntimeProbe,
  OverleafSessionStatus,
  OverleafVerifyProjectRequest,
  OverleafVerifySessionRequest,
  OverleafWriteReconcileInput,
  OverleafWriteReconcileResult,
} from './types.ts';
import {
  isValidOverleafProjectId,
  normalizeOverleafInstanceUrl,
  normalizeOverleafProjectUrl,
} from './url.ts';

export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;

export interface OverleafAdapterOptions {
  runtime?: OverleafRuntimeOptions;
  executor?: OverleafRuntimeExecutor;
  credentialStore?: OverleafCredentialStore;
  rateLimitCooldownMs?: number;
  now?: () => number;
}

function isEditablePermission(permission: OverleafProjectPermission): boolean {
  return permission === 'owner' || permission === 'readAndWrite';
}

export class OverleafAdapter {
  private readonly runtimeOptions: OverleafRuntimeOptions;
  private executor: OverleafRuntimeExecutor | null;
  private readonly credentialStore?: OverleafCredentialStore;
  private readonly rateLimitCooldownMs: number;
  private readonly now: () => number;
  private readonly cooldownByInstance = new Map<string, number>();
  private readonly inflightSessionChecks = new Map<string, Promise<OverleafSessionStatus>>();

  constructor(options: OverleafAdapterOptions = {}) {
    this.runtimeOptions = options.runtime ?? {};
    this.executor = options.executor ?? null;
    this.credentialStore = options.credentialStore;
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  async probeRuntime(): Promise<OverleafRuntimeProbe> {
    return probeOverleafRuntime(this.runtimeOptions);
  }

  getCooldownUntil(instanceUrl: string): number | null {
    const key = instanceUrl.trim().replace(/\/+$/, '').toLowerCase();
    const until = this.cooldownByInstance.get(key);
    if (!until) return null;
    if (until <= this.now()) {
      this.cooldownByInstance.delete(key);
      return null;
    }
    return until;
  }

  clearCooldown(instanceUrl: string): void {
    const key = instanceUrl.trim().replace(/\/+$/, '').toLowerCase();
    this.cooldownByInstance.delete(key);
  }

  private setCooldown(instanceUrl: string): number {
    const key = instanceUrl.trim().replace(/\/+$/, '').toLowerCase();
    const until = this.now() + this.rateLimitCooldownMs;
    this.cooldownByInstance.set(key, until);
    return until;
  }

  protected assertNotInCooldown(instanceUrl: string): void {
    const until = this.getCooldownUntil(instanceUrl);
    if (until !== null) {
      const remainingSec = Math.max(1, Math.ceil((until - this.now()) / 1000));
      throw new OverleafAdapterError(
        'rate_limited',
        `Overleaf instance is in rate-limit cooldown for another ${remainingSec}s. Wait before retrying.`,
        {
          httpStatus: 429,
          retryable: true,
          recoveryAction: 'cooldown_rate_limit',
          preserveBinding: true,
          requiresReauth: false,
          requiresReadback: true,
          cooldownUntilMs: until,
        },
      );
    }
  }

  protected async getExecutor(): Promise<OverleafRuntimeExecutor> {
    if (!this.executor) {
      this.executor = await createOverleafExecutor(this.runtimeOptions);
    }
    return this.executor;
  }

  /**
   * Verifies an Overleaf session credential without mutating any host `olcli` config.
   *
   * - Guards against the `@aloth/olcli` 1.4.0 `midway` false-positive empty list.
   * - Enforces outer rate-limit cooldown without piling extra retries on HTTP 429.
   * - Checks `expectedAccount` when provided so account switches pause safely.
   * - Coalesces concurrent checks for the same `(instance, cookie, expectedAccount)`.
   */
  async verifySession(request: OverleafVerifySessionRequest): Promise<OverleafSessionStatus> {
    const normalized = normalizeOverleafInstanceUrl(request.instanceUrl);
    if (request.signal) {
      return this.verifySessionInternal(normalized.instanceUrl, request);
    }
    const coalesceKey = JSON.stringify([
      normalized.instanceUrl,
      request.credential.cookieName || DEFAULT_OVERLEAF_COOKIE_NAME,
      createHash('sha256').update(request.credential.cookie).digest('hex'),
      request.credential.source,
      request.timeoutMs,
      request.expectedAccount?.accountUserId ?? '',
      request.expectedAccount?.accountEmail ?? '',
    ]);

    const existing = this.inflightSessionChecks.get(coalesceKey);
    if (existing) return existing;

    const promise = this.verifySessionInternal(normalized.instanceUrl, request).finally(() => {
      this.inflightSessionChecks.delete(coalesceKey);
    });
    this.inflightSessionChecks.set(coalesceKey, promise);
    return promise;
  }

  private async verifySessionInternal(
    instanceUrl: string,
    request: OverleafVerifySessionRequest,
  ): Promise<OverleafSessionStatus> {
    if (!request.credential.cookie.trim()) {
      const err = new OverleafAdapterError(
        'not_signed_in',
        'No Overleaf session credential is available on this execution machine.',
      );
      return {
        ok: false,
        signedIn: false,
        instanceUrl,
        runtimeMode: this.executor?.mode ?? null,
        account: null,
        projectCount: null,
        emptyListSuspicious: false,
        requiresUserAccountChoice: false,
        expectedAccount: request.expectedAccount ?? null,
        error: err.toInfo(),
      };
    }

    try {
      if (request.signal?.aborted) throw new OverleafAdapterError('login_cancelled', 'Cancelled');
      this.assertNotInCooldown(instanceUrl);
      const exec = await this.getExecutor();
      const result = await exec.verifySession({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      this.clearCooldown(instanceUrl);

      const sanitized = buildSanitizedAccount({
        instanceUrl,
        accountEmail: result.account.accountEmail,
        accountUserId: result.account.accountUserId,
        credential: request.credential,
      });

      if (request.expectedAccount && !accountsMatch(request.expectedAccount, result.account)) {
        const mismatch = new OverleafAdapterError(
          'account_mismatch',
          'Signed-in Overleaf account does not match the bound account. Sync paused; confirm account selection before continuing.',
          {
            retryable: false,
            recoveryAction: 'pause_account_switch',
            preserveBinding: true,
            requiresReauth: false,
            requiresReadback: true,
          },
        );
        return {
          ok: false,
          signedIn: true,
          instanceUrl,
          runtimeMode: exec.mode,
          account: sanitized,
          projectCount: result.projectCount,
          emptyListSuspicious: result.emptyListSuspicious,
          requiresUserAccountChoice: true,
          expectedAccount: request.expectedAccount,
          error: mismatch.toInfo(),
        };
      }

      return {
        ok: true,
        signedIn: true,
        instanceUrl,
        runtimeMode: exec.mode,
        account: sanitized,
        projectCount: result.projectCount,
        emptyListSuspicious: result.emptyListSuspicious,
        requiresUserAccountChoice: false,
        expectedAccount: request.expectedAccount ?? null,
      };
    } catch (rawErr) {
      const classified = this.classifyAndTrackRateLimit(rawErr, instanceUrl, {
        secretToRedact: request.credential.cookie,
      });
      return {
        ok: false,
        signedIn: false,
        instanceUrl,
        runtimeMode: this.executor?.mode ?? null,
        account: null,
        projectCount: null,
        emptyListSuspicious: false,
        requiresUserAccountChoice: false,
        expectedAccount: request.expectedAccount ?? null,
        error: classified.toInfo(),
      };
    }
  }

  /**
   * Independently verifies both the account session AND target project access
   * (including edit permission and account-switch protection).
   *
   * - Accepts either a standard Overleaf project URL (`/project/<24-hex-id>`)
   *   or a raw 24-hex project ID paired with `request.instanceUrl`.
   * - Distinguishes session expiration (`401`/login form) from single-project
   *   permission loss (`403` while `/project` session remains valid) and from
   *   read-only/review-only collaborator permissions.
   * - Preserves binding and local drafts on transient errors, empty lists,
   *   permission loss, or account switch.
   */
  async verifyProjectAccess(
    request: OverleafVerifyProjectRequest,
  ): Promise<OverleafProjectVerification> {
    let instanceUrl: string;
    let projectId: string;
    let projectUrl: string;

    try {
      instanceUrl = normalizeOverleafInstanceUrl(request.instanceUrl).instanceUrl;
      if (isValidOverleafProjectId(request.projectUrlOrId)) {
        projectId = request.projectUrlOrId.trim().toLowerCase();
        projectUrl = `${instanceUrl}/project/${projectId}`;
      } else {
        const parsed = normalizeOverleafProjectUrl(request.projectUrlOrId);
        if (parsed.instanceUrl !== instanceUrl) {
          throw new OverleafAdapterError(
            'invalid_url',
            'Project and authorized instance must have the same origin.',
          );
        }
        projectId = parsed.projectId;
        projectUrl = parsed.projectUrl;
      }
    } catch (err) {
      const classified = classifyOverleafError(err, {
        secretToRedact: request.credential.cookie,
      });
      return {
        ok: false,
        instanceUrl: '',
        projectId: '',
        projectUrl: '',
        runtimeMode: this.executor?.mode ?? null,
        projectName: null,
        rootDocId: null,
        docCount: 0,
        fileCount: 0,
        permission: 'unknown',
        canEdit: false,
        account: null,
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: false,
        requiresUserAccountChoice: false,
        expectedAccount: request.expectedAccount ?? null,
        error: classified.toInfo(),
      };
    }

    // Step 1: Verify session independently (also enforces account-switch protection
    // and guards against midway empty-list false positives).
    const sessionCheck = await this.verifySession({
      instanceUrl,
      credential: request.credential,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
      expectedAccount: request.expectedAccount,
    });

    if (!sessionCheck.ok) {
      return {
        ok: false,
        instanceUrl,
        projectId,
        projectUrl,
        runtimeMode: sessionCheck.runtimeMode,
        projectName: null,
        rootDocId: null,
        docCount: 0,
        fileCount: 0,
        permission: 'unknown',
        canEdit: false,
        account: sessionCheck.account,
        preserveBinding: true,
        requiresReauth: sessionCheck.error?.requiresReauth ?? false,
        requiresReadback: sessionCheck.error?.requiresReadback ?? true,
        requiresUserAccountChoice: sessionCheck.requiresUserAccountChoice,
        expectedAccount: request.expectedAccount ?? null,
        error: sessionCheck.error,
      };
    }

    // Step 2: Independently probe target project info and live edit permission.
    try {
      const exec = await this.getExecutor();
      const { account, snapshot } = await exec.getProjectSnapshot({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        projectId,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });

      if (snapshot.projectId !== projectId) {
        throw new OverleafAdapterError(
          'project_not_found',
          'The server returned a different project.',
        );
      }
      if (sessionCheck.account && !accountsMatch(sessionCheck.account, account)) {
        throw new OverleafAdapterError(
          'account_mismatch',
          'The signed-in account changed during project verification.',
        );
      }
      const docCount = snapshot.entries.filter((e) => e.type === 'doc').length;
      const fileCount = snapshot.entries.filter((e) => e.type === 'file').length;
      const canEdit = isEditablePermission(snapshot.permissionsLevel);
      const requireEdit = request.requireEditPermission ?? true;

      if (requireEdit && !canEdit) {
        const permErr = new OverleafAdapterError(
          'permission_denied',
          `Account has "${snapshot.permissionsLevel}" access to project "${snapshot.name}", which is insufficient for editing.`,
          {
            httpStatus: 403,
            retryable: false,
            recoveryAction: 'reverify_permission',
            preserveBinding: true,
            requiresReauth: false,
            requiresReadback: false,
          },
        );
        return {
          ok: false,
          instanceUrl,
          projectId: snapshot.projectId,
          projectUrl,
          runtimeMode: exec.mode,
          projectName: snapshot.name,
          rootDocId: snapshot.rootDocId,
          docCount,
          fileCount,
          permission: snapshot.permissionsLevel,
          canEdit: false,
          account: sessionCheck.account,
          preserveBinding: true,
          requiresReauth: false,
          requiresReadback: false,
          requiresUserAccountChoice: false,
          expectedAccount: request.expectedAccount ?? null,
          error: permErr.toInfo(),
        };
      }

      return {
        ok: true,
        instanceUrl,
        projectId: snapshot.projectId,
        projectUrl,
        runtimeMode: exec.mode,
        projectName: snapshot.name,
        rootDocId: snapshot.rootDocId,
        docCount,
        fileCount,
        permission: snapshot.permissionsLevel,
        canEdit,
        account: sessionCheck.account,
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: false,
        requiresUserAccountChoice: false,
        expectedAccount: request.expectedAccount ?? null,
      };
    } catch (rawErr) {
      // Re-verify whether the session itself expired vs target project lost permission!
      const errStatus =
        rawErr && typeof rawErr === 'object' ? (rawErr as { status?: unknown }).status : undefined;
      const rawMsg = rawErr instanceof Error ? rawErr.message : String(rawErr);

      let sessionStillValid = false;
      if (errStatus === 403 || /Could not parse project info/i.test(rawMsg)) {
        try {
          const exec = await this.getExecutor();
          await exec.verifySession({
            instanceUrl,
            cookie: request.credential.cookie,
            cookieName: request.credential.cookieName,
            timeoutMs: request.timeoutMs,
            signal: request.signal,
          });
          sessionStillValid = true;
        } catch (recheckErr) {
          const recheckClassified = this.classifyAndTrackRateLimit(recheckErr, instanceUrl, {
            secretToRedact: request.credential.cookie,
          });
          return {
            ok: false,
            instanceUrl,
            projectId,
            projectUrl,
            runtimeMode: this.executor?.mode ?? null,
            projectName: null,
            rootDocId: null,
            docCount: 0,
            fileCount: 0,
            permission: 'unknown',
            canEdit: false,
            account: sessionCheck.account,
            preserveBinding: true,
            requiresReauth: recheckClassified.requiresReauth,
            requiresReadback: recheckClassified.requiresReadback,
            requiresUserAccountChoice: false,
            expectedAccount: request.expectedAccount ?? null,
            error: recheckClassified.toInfo(),
          };
        }
      }

      const classified = this.classifyAndTrackRateLimit(rawErr, instanceUrl, {
        sessionKnownValid: sessionStillValid,
        secretToRedact: request.credential.cookie,
      });

      return {
        ok: false,
        instanceUrl,
        projectId,
        projectUrl,
        runtimeMode: this.executor?.mode ?? null,
        projectName: null,
        rootDocId: null,
        docCount: 0,
        fileCount: 0,
        permission: 'unknown',
        canEdit: false,
        account: sessionCheck.account,
        preserveBinding: true,
        requiresReauth: classified.requiresReauth,
        requiresReadback: classified.requiresReadback,
        requiresUserAccountChoice: classified.code === 'account_mismatch',
        expectedAccount: request.expectedAccount ?? null,
        error: classified.toInfo(),
      };
    }
  }

  /**
   * Explicit, user-initiated isolated browser sign-in.
   *
   * - Never launched automatically by session checks.
   * - Supports cancellation via `options.signal` and always preserves form state.
   * - Rejects headless environments cleanly when no custom `startBrowser` is given.
   * - Validates the captured cookie against the Overleaf instance and checks
   *   `expectedAccount` before persisting to `credentialStore`.
   */
  async startBrowserLogin(
    options: OverleafBrowserLoginOptions,
  ): Promise<OverleafBrowserLoginResult> {
    let instanceUrl: string;
    try {
      instanceUrl = normalizeOverleafInstanceUrl(options.instanceUrl).instanceUrl;
    } catch (err) {
      const classified = classifyOverleafError(err);
      return {
        ok: false,
        cancelled: false,
        instanceUrl: '',
        account: null,
        preserveForm: true,
        preserveBinding: true,
        requiresUserAccountChoice: false,
        error: classified.toInfo(),
      };
    }

    if (options.signal?.aborted) {
      const cancelled = new OverleafAdapterError(
        'login_cancelled',
        'Overleaf login was cancelled.',
      );
      return {
        ok: false,
        cancelled: true,
        instanceUrl,
        account: null,
        preserveForm: true,
        preserveBinding: true,
        requiresUserAccountChoice: false,
        error: cancelled.toInfo(),
      };
    }

    let startBrowser = options.startBrowser;
    if (!startBrowser) {
      if (isHeadlessExecutionEnvironment(options.platform, options.env)) {
        const err = new OverleafAdapterError(
          'browser_unavailable',
          'Execution machine has no graphical display (headless). Reuse an existing olcli authorization on this machine or import a session cookie via hidden input.',
        );
        return {
          ok: false,
          cancelled: false,
          instanceUrl,
          account: null,
          preserveForm: true,
          preserveBinding: true,
          requiresUserAccountChoice: false,
          error: err.toInfo(),
        };
      }
      try {
        const browser = findInstalledBrowser({
          env: options.env,
          platform: options.platform,
        });
        startBrowser = createChromiumLauncher(browser.path);
      } catch (err) {
        const classified = classifyOverleafError(err);
        return {
          ok: false,
          cancelled: false,
          instanceUrl,
          account: null,
          preserveForm: true,
          preserveBinding: true,
          requiresUserAccountChoice: false,
          error: classified.toInfo(),
        };
      }
    }

    let validatedSession: OverleafSessionStatus | null = null;
    try {
      const captured = await runIsolatedBrowserLogin({
        instanceUrl,
        cookieName: options.cookieName,
        startBrowser,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        pollMs: options.pollMs,
        recheckMs: options.recheckMs,
        tmpRoot: options.tmpRoot,
        onProfileCreated: options.onProfileCreated,
        validate: async (candidate) => {
          const check = await this.verifySession({
            instanceUrl,
            credential: {
              cookie: candidate.value,
              cookieName: candidate.name,
              source: 'ephemeral_cookie',
            },
            signal: options.signal,
          });
          if (check.signedIn && check.ok) {
            validatedSession = check;
            return true;
          }
          return false;
        },
      });

      const session =
        validatedSession ??
        (await this.verifySession({
          instanceUrl,
          credential: {
            cookie: captured.value,
            cookieName: captured.name,
            source: 'ephemeral_cookie',
          },
          signal: options.signal,
        }));

      const accountIdentity = {
        accountEmail: session.account?.accountEmail ?? null,
        accountUserId: session.account?.accountUserId ?? null,
      };

      if (options.expectedAccount && !accountsMatch(options.expectedAccount, accountIdentity)) {
        const mismatch = new OverleafAdapterError(
          'account_mismatch',
          'Browser sign-in completed under a different Overleaf account than the bound project. Original binding was preserved; confirm account switch explicitly.',
          {
            retryable: false,
            recoveryAction: 'pause_account_switch',
            preserveBinding: true,
            preserveForm: true,
            requiresReauth: false,
            requiresReadback: true,
          },
        );
        return {
          ok: false,
          cancelled: false,
          instanceUrl,
          account: session.account,
          preserveForm: true,
          preserveBinding: true,
          requiresUserAccountChoice: true,
          error: mismatch.toInfo(),
        };
      }

      if (options.persistScope && this.credentialStore) {
        await this.credentialStore.set(
          {
            ...options.persistScope,
            instanceUrl,
            accountKey:
              options.persistScope.accountKey ??
              session.account?.accountUserId ??
              session.account?.accountEmail ??
              'default',
          },
          {
            cookie: captured.value,
            cookieName: captured.name,
            accountEmail: accountIdentity.accountEmail,
            accountUserId: accountIdentity.accountUserId,
          },
        );
        return {
          ok: true,
          cancelled: false,
          instanceUrl,
          account: buildSanitizedAccount({
            instanceUrl,
            accountEmail: accountIdentity.accountEmail,
            accountUserId: accountIdentity.accountUserId,
            credential: {
              cookie: captured.value,
              cookieName: captured.name,
              source: 'muho_store',
              configPath: this.credentialStore.storagePath,
            },
            configModeOctal: this.credentialStore.storageKind === 'file' ? '0600' : null,
          }),
          preserveForm: true,
          preserveBinding: true,
          requiresUserAccountChoice: false,
        };
      }

      return {
        ok: true,
        cancelled: false,
        instanceUrl,
        account: session.account,
        ephemeralCredential: {
          cookie: captured.value,
          cookieName: captured.name,
          source: 'ephemeral_cookie',
        },
        preserveForm: true,
        preserveBinding: true,
        requiresUserAccountChoice: false,
      };
    } catch (err) {
      const classified = classifyOverleafError(err);
      return {
        ok: false,
        cancelled: classified.code === 'login_cancelled',
        instanceUrl,
        account: null,
        preserveForm: true,
        preserveBinding: true,
        requiresUserAccountChoice: false,
        error: classified.toInfo(),
      };
    }
  }

  async getProjectSnapshot(request: OverleafProjectOpRequest): Promise<OverleafProjectSnapshot> {
    const instanceUrl = normalizeOverleafInstanceUrl(request.instanceUrl).instanceUrl;
    this.assertNotInCooldown(instanceUrl);
    try {
      const exec = await this.getExecutor();
      const { snapshot } = await exec.getProjectSnapshot({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        projectId: request.projectId,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      this.clearCooldown(instanceUrl);
      return snapshot;
    } catch (err) {
      throw this.classifyAndTrackRateLimit(err, instanceUrl, {
        secretToRedact: request.credential.cookie,
      });
    }
  }

  async downloadProjectZip(request: OverleafProjectOpRequest): Promise<Buffer> {
    const instanceUrl = normalizeOverleafInstanceUrl(request.instanceUrl).instanceUrl;
    this.assertNotInCooldown(instanceUrl);
    try {
      const exec = await this.getExecutor();
      const zip = await exec.downloadProjectZip({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        projectId: request.projectId,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      this.clearCooldown(instanceUrl);
      return zip;
    } catch (err) {
      throw this.classifyAndTrackRateLimit(err, instanceUrl, {
        secretToRedact: request.credential.cookie,
      });
    }
  }

  async readDocument(request: OverleafReadDocRequest): Promise<OverleafDocSnapshot> {
    const instanceUrl = normalizeOverleafInstanceUrl(request.instanceUrl).instanceUrl;
    this.assertNotInCooldown(instanceUrl);
    try {
      const exec = await this.getExecutor();
      const doc = await exec.readDoc({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        projectId: request.projectId,
        filePath: request.filePath,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      this.clearCooldown(instanceUrl);
      return doc;
    } catch (err) {
      throw this.classifyAndTrackRateLimit(err, instanceUrl, {
        secretToRedact: request.credential.cookie,
      });
    }
  }

  async planDocumentEdit(request: OverleafPlanDocEditRequest): Promise<OverleafEditPlan> {
    const instanceUrl = normalizeOverleafInstanceUrl(request.instanceUrl).instanceUrl;
    this.assertNotInCooldown(instanceUrl);
    try {
      const exec = await this.getExecutor();
      const plan = await exec.planDocEdit({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        projectId: request.projectId,
        filePath: request.filePath,
        content: request.content,
        baseContent: request.baseContent,
        createIfMissing: request.createIfMissing,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      this.clearCooldown(instanceUrl);
      return plan;
    } catch (err) {
      throw this.classifyAndTrackRateLimit(err, instanceUrl, {
        secretToRedact: request.credential.cookie,
      });
    }
  }

  async downloadCompiledPdf(request: OverleafDownloadPdfRequest): Promise<Buffer> {
    const instanceUrl = normalizeOverleafInstanceUrl(request.instanceUrl).instanceUrl;
    this.assertNotInCooldown(instanceUrl);
    try {
      const exec = await this.getExecutor();
      const pdf = await exec.downloadPdf({
        instanceUrl,
        cookie: request.credential.cookie,
        cookieName: request.credential.cookieName,
        projectId: request.projectId,
        resourcePath: request.resourcePath,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      this.clearCooldown(instanceUrl);
      return pdf;
    } catch (err) {
      throw this.classifyAndTrackRateLimit(err, instanceUrl, {
        secretToRedact: request.credential.cookie,
      });
    }
  }

  async reconcileUnknownWrite(
    input: OverleafWriteReconcileInput,
  ): Promise<OverleafWriteReconcileResult> {
    if (
      input.accountMatches === false ||
      input.targetMatches === false ||
      input.remote === undefined ||
      input.remote === input.approved ||
      input.current !== input.approved ||
      input.remote === input.base ||
      input.binary
    ) {
      return reconcileUnknownWriteOutcome(input, conservativeMerge3Way);
    }

    try {
      const exec = await this.getExecutor();
      const mergeResult = await exec.merge3Way(input.base, input.current, input.remote);
      return reconcileUnknownWriteOutcome(input, () => mergeResult);
    } catch {
      return reconcileUnknownWriteOutcome(input, conservativeMerge3Way);
    }
  }

  async dispose(): Promise<void> {
    if (this.executor) {
      await this.executor.dispose();
    }
  }

  protected classifyAndTrackRateLimit(
    err: unknown,
    instanceUrl: string,
    context: { sessionKnownValid?: boolean; secretToRedact?: string } = {},
  ): OverleafAdapterError {
    const provisional = classifyOverleafError(err, context);
    if (provisional.code === 'rate_limited') {
      const cooldownUntilMs = provisional.cooldownUntilMs ?? this.setCooldown(instanceUrl);
      return new OverleafAdapterError('rate_limited', provisional.message, {
        httpStatus: 429,
        retryable: true,
        recoveryAction: 'cooldown_rate_limit',
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: true,
        cooldownUntilMs,
        detail: provisional.detail,
      });
    }
    return provisional;
  }
}
