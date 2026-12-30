import { redactOverleafSecrets } from './credentials.ts';

export const PART_BYTES = 4 * 1024 * 1024;
export const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
export const MAX_REPLY_BYTES = 32 * 1024 * 1024;
export const ACTION_SECONDS = 180;

export class PaperRemoteError extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly requiresReadback = false,
  ) {
    super(message);
    this.name = kind === 'cancelled' ? 'AbortError' : 'PaperRemoteError';
  }
}

// Check the actual serialized data, including nested fields and escaped JSON keys.
// Account fingerprints and maskedCookie are public. Credential material is machine-local.
const secretKey =
  /^(?:cookie|cookies|setcookie|sessioncookie|cookiesecret|overleafsession2?|overleafsid|sharelatexsid|overleafpassword|password|authorization|credential|credentials|ephemeralcredential|csrf|csrftoken|xcsrftoken|apikey|secret|token|accesstoken|refreshtoken|nodetoken|clienttoken)$/i;

export function parsePaperMessage(bytes: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (key, value) => {
      if (
        secretKey.test(key.replace(/[-_.]/g, '')) ||
        redactOverleafSecrets(key) !== key ||
        (typeof value === 'string' && redactOverleafSecrets(value) !== value)
      ) {
        throw new PaperRemoteError(
          'credential_forbidden',
          'Paper credentials must stay on the execution machine.',
        );
      }
      return value;
    });
  } catch (error) {
    if (error instanceof PaperRemoteError) throw error;
    throw new PaperRemoteError('invalid_message', 'Invalid paper transport JSON.');
  }
}

export function encodePaperRequest(request: unknown): Buffer {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(JSON.stringify(request));
  } catch {
    throw new PaperRemoteError('invalid_message', 'Expected a JSON paper request.');
  }
  if (bytes.length > MAX_REQUEST_BYTES) {
    throw new PaperRemoteError('payload_too_large', 'Paper request exceeds 16 MiB.');
  }
  parsePaperMessage(bytes);
  return bytes;
}

type PaperReply<T> =
  | { ok: true; result: T }
  | { ok: false; error: { kind: string; message: string } };

export function decodePaperReply<T>(bytes: Buffer): PaperReply<T> {
  const reply = parsePaperMessage(bytes);
  if (reply && typeof reply === 'object' && 'ok' in reply) {
    if (reply.ok === true && 'result' in reply) return { ok: true, result: reply.result as T };
    if (reply.ok === false && 'error' in reply) {
      const error = reply.error;
      if (
        error &&
        typeof error === 'object' &&
        'kind' in error &&
        typeof error.kind === 'string' &&
        /^[\w.-]{1,80}$/.test(error.kind) &&
        'message' in error &&
        typeof error.message === 'string'
      ) {
        return { ok: false, error: { kind: error.kind, message: error.message.slice(0, 2048) } };
      }
    }
  }
  throw new PaperRemoteError('invalid_message', 'Invalid paper worker response.', true);
}
