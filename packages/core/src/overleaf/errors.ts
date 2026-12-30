import { redactOverleafSecrets } from './credentials.ts';
import type { OverleafErrorCode, OverleafErrorInfo, OverleafRecoveryAction } from './types.ts';

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
]);

export interface OverleafErrorOptions {
  httpStatus?: number;
  retryable?: boolean;
  recoveryAction?: OverleafRecoveryAction;
  preserveBinding?: boolean;
  preserveForm?: boolean;
  requiresReauth?: boolean;
  requiresReadback?: boolean;
  cooldownUntilMs?: number;
  detail?: string;
  cause?: unknown;
}

export class OverleafAdapterError extends Error {
  readonly code: OverleafErrorCode;
  readonly httpStatus?: number;
  readonly retryable: boolean;
  readonly recoveryAction: OverleafRecoveryAction;
  readonly preserveBinding: boolean;
  readonly preserveForm: boolean;
  readonly requiresReauth: boolean;
  readonly requiresReadback: boolean;
  readonly cooldownUntilMs?: number;
  readonly detail?: string;

  constructor(code: OverleafErrorCode, message: string, options: OverleafErrorOptions = {}) {
    const safeMessage = redactOverleafSecrets(message);
    super(safeMessage, options.cause ? { cause: options.cause } : undefined);
    this.name = 'OverleafAdapterError';
    this.code = code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable ?? defaultRetryable(code);
    this.recoveryAction = options.recoveryAction ?? defaultRecoveryAction(code);
    this.preserveBinding = options.preserveBinding ?? true;
    this.preserveForm = options.preserveForm ?? true;
    this.requiresReauth =
      options.requiresReauth ?? (code === 'session_expired' || code === 'not_signed_in');
    this.requiresReadback = options.requiresReadback ?? defaultRequiresReadback(code);
    this.cooldownUntilMs = options.cooldownUntilMs;
    this.detail = options.detail ? redactOverleafSecrets(options.detail) : undefined;
  }

  toInfo(): OverleafErrorInfo {
    return {
      code: this.code,
      message: this.message,
      ...(this.httpStatus !== undefined ? { httpStatus: this.httpStatus } : {}),
      retryable: this.retryable,
      recoveryAction: this.recoveryAction,
      preserveBinding: this.preserveBinding,
      preserveForm: this.preserveForm,
      requiresReauth: this.requiresReauth,
      requiresReadback: this.requiresReadback,
      ...(this.cooldownUntilMs !== undefined ? { cooldownUntilMs: this.cooldownUntilMs } : {}),
      ...(this.detail ? { detail: this.detail } : {}),
    };
  }
}

function defaultRetryable(code: OverleafErrorCode): boolean {
  return (
    code === 'rate_limited' ||
    code === 'network_error' ||
    code === 'server_error' ||
    code === 'timeout' ||
    code === 'interstitial_blocked'
  );
}

function defaultRecoveryAction(code: OverleafErrorCode): OverleafRecoveryAction {
  switch (code) {
    case 'not_signed_in':
    case 'session_expired':
      return 'reauth_bound_node';
    case 'permission_denied':
    case 'project_not_found':
      return 'reverify_permission';
    case 'rate_limited':
      return 'cooldown_rate_limit';
    case 'network_error':
    case 'server_error':
    case 'timeout':
      return 'wait_network_retry';
    case 'interstitial_blocked':
    case 'empty_list_unverified':
      return 'preserve_and_warn';
    case 'account_mismatch':
      return 'pause_account_switch';
    default:
      return 'preserve_and_warn';
  }
}

function defaultRequiresReadback(code: OverleafErrorCode): boolean {
  return (
    code === 'session_expired' ||
    code === 'network_error' ||
    code === 'server_error' ||
    code === 'timeout' ||
    code === 'rate_limited' ||
    code === 'ot_conflict'
  );
}

export interface ClassifyErrorContext {
  /**
   * True when the error originated from a project-scoped endpoint (such as
   * `/project/<id>`) while the account session itself is known to be valid.
   */
  sessionKnownValid?: boolean;
  /**
   * Explicit cooldown timestamp to attach when classifying HTTP 429.
   */
  cooldownUntilMs?: number;
  /**
   * Optional raw cookie value to guarantee it is never leaked in messages.
   */
  secretToRedact?: string;
}

function extractNumericStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const status = (err as { status?: unknown }).status;
  if (typeof status === 'number' && Number.isInteger(status)) return status;
  const message = (err as { message?: unknown }).message;
  if (typeof message === 'string') {
    const match = message.match(/\bHTTP\s+(\d{3})\b/i);
    if (match?.[1]) return Number.parseInt(match[1], 10);
  }
  return undefined;
}

function extractErrnoCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string') return code;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') return causeCode;
  }
  return undefined;
}

function sanitizeText(text: string, secretToRedact?: string): string {
  let out = text;
  if (secretToRedact && secretToRedact.length >= 4) {
    out = out.split(secretToRedact).join('[REDACTED]');
  }
  return redactOverleafSecrets(out);
}

/**
 * Classifies SDK, HTTP, Socket.IO, and Node/Bun runtime errors into a stable,
 * sanitized `OverleafAdapterError` with recovery instructions for KB-120/121.
 */
export function classifyOverleafError(
  error: unknown,
  context: ClassifyErrorContext = {},
): OverleafAdapterError {
  if (error instanceof OverleafAdapterError) {
    if (context.secretToRedact) {
      return new OverleafAdapterError(
        error.code,
        sanitizeText(error.message, context.secretToRedact),
        {
          httpStatus: error.httpStatus,
          retryable: error.retryable,
          recoveryAction: error.recoveryAction,
          preserveBinding: error.preserveBinding,
          preserveForm: error.preserveForm,
          requiresReauth: error.requiresReauth,
          requiresReadback: error.requiresReadback,
          cooldownUntilMs: error.cooldownUntilMs,
          detail: error.detail ? sanitizeText(error.detail, context.secretToRedact) : undefined,
        },
      );
    }
    return error;
  }

  const name = error instanceof Error ? error.name : '';
  const rawMessage = error instanceof Error ? error.message : String(error);
  const rawDetail =
    error && typeof error === 'object' && typeof (error as { detail?: unknown }).detail === 'string'
      ? (error as { detail: string }).detail
      : '';
  const message = sanitizeText(rawMessage, context.secretToRedact);
  const detail = rawDetail ? sanitizeText(rawDetail, context.secretToRedact) : undefined;
  const combined = `${message} ${detail ?? ''}`.trim();
  const status = extractNumericStatus(error);
  const errno = extractErrnoCode(error);

  // Compiled Bun binary ENOENT on /$bunfs/package.json inside @aloth/olcli
  if (
    errno === 'ENOENT' &&
    (/\/\$bunfs\//i.test(combined) || /B:[\\/]~BUN[\\/]/i.test(combined)) &&
    /package\.json/i.test(combined)
  ) {
    return new OverleafAdapterError(
      'runtime_incompatible',
      'Embedded @aloth/olcli 1.4.0 cannot initialize inside a Bun --compile binary because it reads ../package.json from /$bunfs/. Use isolated-node mode or bundle with a build-time package.json substitution.',
      { detail: combined, retryable: false, requiresReauth: false, requiresReadback: false },
    );
  }

  if (name === 'BrowserSignInAborted' || name === 'AbortError') {
    return new OverleafAdapterError('login_cancelled', 'Overleaf login was cancelled.', {
      detail,
      retryable: false,
      preserveBinding: true,
      preserveForm: true,
      requiresReauth: false,
      requiresReadback: false,
    });
  }

  if (name === 'BrowserNotFoundError') {
    return new OverleafAdapterError('browser_unavailable', message, {
      detail,
      retryable: false,
      preserveBinding: true,
      preserveForm: true,
      requiresReauth: false,
      requiresReadback: false,
    });
  }

  if (name === 'OtEditConflictError') {
    return new OverleafAdapterError('ot_conflict', message, {
      detail,
      retryable: false,
      requiresReauth: false,
      requiresReadback: true,
    });
  }

  if (name === 'OtPermissionError') {
    return new OverleafAdapterError('permission_denied', message, {
      httpStatus: 403,
      detail,
      retryable: false,
      recoveryAction: 'reverify_permission',
      preserveBinding: true,
      requiresReauth: false,
      requiresReadback: false,
    });
  }

  if (name === 'OtUnsupportedFormatError') {
    return new OverleafAdapterError('ot_unsupported_format', message, {
      detail,
      retryable: false,
      requiresReauth: false,
      requiresReadback: false,
    });
  }

  // Interstitial / WAF / maintenance 200 OK page missing CSRF token: preserve existing session!
  if (/No CSRF token on the project page/i.test(combined)) {
    return new OverleafAdapterError(
      'interstitial_blocked',
      'Overleaf returned an unexpected page without a CSRF token (possible interstitial or maintenance page). Existing session and binding were preserved.',
      {
        httpStatus: status ?? 200,
        detail: combined,
        retryable: true,
        recoveryAction: 'preserve_and_warn',
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: true,
      },
    );
  }

  // Rate limiting (HTTP 429) — SDK already performed built-in retries
  if (status === 429 || /\b429\b|rate limit/i.test(combined)) {
    return new OverleafAdapterError(
      'rate_limited',
      'Overleaf rate-limited requests (HTTP 429) after SDK retry backoff. Entering cooldown before retrying.',
      {
        httpStatus: 429,
        detail: combined,
        retryable: true,
        recoveryAction: 'cooldown_rate_limit',
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: true,
        cooldownUntilMs: context.cooldownUntilMs,
      },
    );
  }

  // Single-project 403 when session itself is known valid -> permission lost, NOT session expired!
  if (status === 403 && context.sessionKnownValid) {
    return new OverleafAdapterError(
      'permission_denied',
      'Access to the target Overleaf project was denied (HTTP 403) while the account session remains valid. Verify project permissions before retrying.',
      {
        httpStatus: 403,
        detail: combined,
        retryable: false,
        recoveryAction: 'reverify_permission',
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: false,
      },
    );
  }

  // Session expired / auth rejected (401, session-level 403, login redirect, login form)
  if (
    name === 'SessionExpiredError' ||
    status === 401 ||
    status === 403 ||
    /Session expired|login page|redirect to the login page/i.test(combined)
  ) {
    return new OverleafAdapterError(
      'session_expired',
      'Overleaf session expired or was rejected. Re-authenticate on the bound node to resume.',
      {
        httpStatus: status,
        detail: combined,
        retryable: false,
        recoveryAction: 'reauth_bound_node',
        preserveBinding: true,
        requiresReauth: true,
        requiresReadback: true,
      },
    );
  }

  if (status === 404 || /Project not found|Doc not found/i.test(combined)) {
    return new OverleafAdapterError('project_not_found', message, {
      httpStatus: status ?? 404,
      detail: combined,
      retryable: false,
      recoveryAction: 'reverify_permission',
      preserveBinding: true,
      requiresReauth: false,
      requiresReadback: false,
    });
  }

  if (status !== undefined && status >= 500 && status <= 599) {
    return new OverleafAdapterError(
      'server_error',
      `Overleaf returned server error HTTP ${status}. Binding preserved; retry when service recovers.`,
      {
        httpStatus: status,
        detail: combined,
        retryable: true,
        recoveryAction: 'wait_network_retry',
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: true,
      },
    );
  }

  if (/Request timeout after \d+ms|timed out/i.test(combined) || errno === 'ETIMEDOUT') {
    return new OverleafAdapterError('timeout', `Overleaf request timed out: ${message}`, {
      detail: combined,
      retryable: true,
      recoveryAction: 'wait_network_retry',
      preserveBinding: true,
      requiresReauth: false,
      requiresReadback: true,
    });
  }

  if (
    (errno && NETWORK_CODES.has(errno)) ||
    /socket hang up|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|network/i.test(combined)
  ) {
    return new OverleafAdapterError(
      'network_error',
      `Network error communicating with Overleaf${errno ? ` (${errno})` : ''}. Binding preserved; retry once connectivity returns.`,
      {
        detail: combined,
        retryable: true,
        recoveryAction: 'wait_network_retry',
        preserveBinding: true,
        requiresReauth: false,
        requiresReadback: true,
      },
    );
  }

  return new OverleafAdapterError('unknown', message || 'Unknown Overleaf adapter error.', {
    httpStatus: status,
    detail: combined || undefined,
    retryable: false,
    preserveBinding: true,
    requiresReauth: false,
    requiresReadback: false,
  });
}
